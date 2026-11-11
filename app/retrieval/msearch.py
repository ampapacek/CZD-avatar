from __future__ import annotations

import re
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import httpx

from app.retrieval.base import (
    MIN_RELATIVE_SCORE_OPTION,
    MIN_SCORE_OPTION,
    OptionSpec,
    Snippet,
    filter_by_thresholds,
    option,
)
from app.retrieval.config import RetrieverConfigError, env_value, read_config


_MIN_FALLBACK_UNIQUE_WORDS = 10
MODES = ("hybrid", "semantic", "keyword")

# The per-request options, in the order the browser draws them.
OPTIONS = (
    MIN_RELATIVE_SCORE_OPTION,
    OptionSpec(
        "min_confidence",
        "Min. confidence",
        "number",
        0.0,
        1.0,
        0.05,
        nullable=True,
        note="Filtruje výsledky podle confidence vrácené mSearchem.",
    ),
    OptionSpec(
        "rescore",
        "Re-ranking – zpřesní pořadí dokumentů (cross-encoder).",
        "boolean",
        warning=(
            "Pozor: při re-rankingu přes mSearch jsou skóre na jiné škále a bývají nižší. "
            "Zkontroluj hodnotu Min. vůči nejlepšímu, ať nevyfiltruje příliš mnoho výsledků."
        ),
    ),
    OptionSpec("mode", "Režim vyhledávání", "choice", choices=MODES, shown=False),
    MIN_SCORE_OPTION,
)
# Config fields that do not change an answer, left out of the answer-cache key.
KEY_IGNORED = frozenset({"username_env", "password_env", "timeout", "collections_cache_ttl_seconds"})


@dataclass(frozen=True, slots=True)
class MSearchConfig:
    """A ``[[retrievers]]`` entry of type ``msearch``. The per-request options
    (``mode``, ``min_confidence``, ``rescore``, ``min_score``,
    ``min_relative_score``) default to the values here."""

    base_url: str
    # Names of the variables that hold the credentials, not the credentials.
    username_env: str
    password_env: str
    mode: str = "hybrid"
    # None: not sent, mSearch's own default applies.
    min_confidence: float | None = None
    # Ask mSearch to rescore results server-side with its cross-encoder. Faster
    # and usually better than the local reranker, but returns only the
    # reordered list (no score blend / baseline comparison).
    rescore: bool = False
    min_score: float = 0.2
    min_relative_score: float = 0.3
    timeout: float = 60.0
    # mSearch publishes new collection versions rarely; the background
    # discovery in app.main refreshes the list daily, this is the fallback.
    collections_cache_ttl_seconds: float = 172800


def parse_config(raw: Mapping[str, Any]) -> MSearchConfig:
    config = read_config(MSearchConfig, raw)
    for name in ("base_url", "username_env", "password_env"):
        if not getattr(config, name):
            raise RetrieverConfigError(f"needs a non-empty '{name}'.")
    if config.mode not in MODES:
        raise RetrieverConfigError(f"'mode' must be one of {', '.join(MODES)}.")
    if config.timeout <= 0 or config.collections_cache_ttl_seconds <= 0:
        raise RetrieverConfigError("'timeout' and 'collections_cache_ttl_seconds' must be above 0.")
    return config


class MSearchRetriever:
    """Fetch mSearch documents and normalize their passages to snippets."""

    def __init__(
        self,
        config: MSearchConfig,
        transport: httpx.BaseTransport | None = None,
        credentials: tuple[str, str] | None = None,
    ) -> None:
        self.config = config
        # Tests pass a transport that answers in memory; None is the real network.
        self._transport = transport
        # Tests pass the credentials; None reads the variables the config names.
        self._credentials = credentials
        self._collections: list[dict[str, str]] = []
        self._collections_fetched_at: float | None = None

    def _auth(self) -> tuple[str, str] | None:
        username, password = self._credentials or (
            env_value(self.config.username_env),
            env_value(self.config.password_env),
        )
        return (username, password) if username and password else None

    def list_collections(self, force_refresh: bool = False) -> list[dict[str, str]]:
        """Every collection the account can search, cached for
        ``collections_cache_ttl_seconds``.

        mSearch publishes new collection versions rarely. The background
        discovery task in ``app.main`` re-fetches the list daily; the TTL is
        only the request-side fallback for when that refresh keeps failing.
        A failed fetch returns the last good list, and without credentials the
        list is empty.
        """

        auth = self._auth()
        if auth is None:
            return []

        now = time.time()
        fetched_at = self._collections_fetched_at
        ttl_seconds = self.config.collections_cache_ttl_seconds
        if fetched_at is not None and not force_refresh and now - fetched_at < ttl_seconds:
            return self._collections

        try:
            with httpx.Client(timeout=min(self.config.timeout, 10.0), transport=self._transport) as client:
                response = client.get(
                    f"{self.base_url}/msearch/collections",
                    params={"include_public": "false", "reload": "false"},
                    auth=auth,
                )
                response.raise_for_status()
                data = response.json()
        except Exception:
            return self._collections

        collections = data.get("collections") if isinstance(data, dict) else None
        if not isinstance(collections, list):
            return self._collections
        self._collections = [
            {
                "collection_id": collection_id,
                "collection_name": _string(item.get("collection_name")),
                "last_modified": _string(item.get("last_modified")),
            }
            for item in collections
            if isinstance(item, dict) and (collection_id := _string(item.get("collection_id")))
        ]
        self._collections_fetched_at = now
        return self._collections

    def retrieve(
        self,
        query: str,
        *,
        collection: str | None,
        limit: int,
        options: Mapping[str, Any],
    ) -> list[Snippet]:
        """Options: ``mode``, ``min_confidence``, ``rescore`` (server-side
        cross-encoder), ``min_score`` and ``min_relative_score``."""

        if limit <= 0:
            return []
        auth = self._auth()
        if auth is None:
            raise RuntimeError(
                f"{self.config.username_env} and {self.config.password_env} must be configured for mSearch retrieval."
            )
        if not collection:
            raise RuntimeError("mSearch retrieval needs a collection.")

        payload: dict[str, Any] = {
            "collections": [collection],
            "query": query,
            "max_results": limit,
            "mode": option(options, "mode", self.config.mode),
            "include_content": ["full"],
            "result_format": "flat",
            "highlight": True,
        }
        min_confidence = option(options, "min_confidence", self.config.min_confidence)
        if min_confidence is not None:
            payload["min_confidence"] = min_confidence
        # Rescoring reorders the list server-side and rescales the scores;
        # omitting it keeps mSearch's default ordering. The rescaled scores are
        # what filter_by_thresholds below then sees, so min_score and
        # min_relative_score apply to the rescored values.
        if option(options, "rescore", self.config.rescore):
            payload["rescore_method"] = "cross_encoder"

        data = self._search(payload, auth)
        records = _records_from_response(data, limit)
        if len(records) < limit and _document_count(data) >= limit:
            expanded_payload = {**payload, "max_results": limit * 2}
            data = self._search(expanded_payload, auth)
            records = _records_from_response(data, limit * 2)
        return filter_by_thresholds(
            records,
            option(options, "min_score", self.config.min_score),
            option(options, "min_relative_score", self.config.min_relative_score),
        )[:limit]

    @property
    def base_url(self) -> str:
        return self.config.base_url.rstrip("/")

    def _search(self, payload: dict[str, Any], auth: tuple[str, str]) -> dict[str, Any]:
        with httpx.Client(timeout=self.config.timeout, transport=self._transport) as client:
            response = client.post(
                f"{self.base_url}/msearch/collections/search",
                auth=auth,
                json=payload,
            )
            response.raise_for_status()
            data = response.json()
        return data if isinstance(data, dict) else {}


def _records_from_response(data: dict[str, Any], limit: int) -> list[Snippet]:
    documents = data.get("documents") if isinstance(data, dict) else None
    if not isinstance(documents, list):
        return []

    records: list[Snippet] = []
    for index, item in enumerate(documents[:limit], start=1):
        if not isinstance(item, dict):
            continue
        document = item.get("document") if isinstance(item.get("document"), dict) else {}
        raw_id = _string(document.get("id")) or _string(item.get("document_id")) or f"msearch-{index}"
        display_id = _trim_doc_id(raw_id)
        score = _float(item.get("score"))
        text = _document_text(item, document)
        if not text:
            continue
        if not _string(document.get("content")) and _unique_word_count(text) < _MIN_FALLBACK_UNIQUE_WORDS:
            continue

        url = _collapse_leading_slashes(_string(document.get("url")))
        # `Název` is the collection-level name curated in MAMA (e.g. "Archiv
        # časopisu Soudobé dějiny"); `title` is usually just the file name. Only
        # some collections carry `Název` and `Citace`; `Citace` is often empty
        # even when `Název` is set.
        title = _string(document.get("Název")) or _string(document.get("title")) or display_id or "mSearch dokument"
        source_citation = _string(document.get("Citace")) or None
        page_number = _page_number(document.get("page_number"))
        url = _url_with_page(url, page_number)
        # Which mSearch channel found the hit: "sem", "key" or, in hybrid mode,
        # "sem-key". Only the first two map onto a score field below, so the raw
        # value is carried in metadata for the UI to name the channel — mSearch
        # returns a single score per hit, never one per channel.
        retrieval_channel = _string(item.get("source")) or None

        records.append(
            Snippet(
                id=f"msearch:{raw_id}",
                text=text,
                metadata={
                    "source_kind": "msearch",
                    "title": title,
                    "source_path": display_id,
                    "source_path_display": display_id,
                    "page_number": page_number,
                    "url": url,
                    "document_url": url,
                    "source_url": url,
                    "source_name": "mSearch",
                    "source_citation": source_citation,
                    "retrieval_channel": retrieval_channel,
                },
                score=score,
                dense_score=score if item.get("source") == "sem" else None,
                bm25_score=score if item.get("source") == "key" else None,
            )
        )
    return records


def _document_count(data: dict[str, Any]) -> int:
    documents = data.get("documents") if isinstance(data, dict) else None
    return len(documents) if isinstance(documents, list) else 0


def _document_text(item: dict[str, Any], document: dict[str, Any]) -> str:
    # `document.content` is the full chunk text (requested via include_content=full).
    # Prefer it over `passages`: with highlight=true, BM25 (source="key") hits return
    # `passages` whose entries are single matched query tokens, not real passage text.
    # Highlighting cited terms within this text is a frontend concern.
    content = _string(document.get("content"))
    if content:
        return content

    passages = item.get("passages")
    if isinstance(passages, list):
        # Skip single-token highlight fragments; keep only real multi-word snippets.
        texts = [
            text
            for passage in passages
            if isinstance(passage, dict)
            and (text := _string(passage.get("text")))
            and len(text.split()) > 1
        ]
        text = "\n\n".join(texts)
        if text:
            return text

    sections = item.get("sections")
    if isinstance(sections, list):
        texts = []
        for section in sections:
            if isinstance(section, dict):
                text = _string(section.get("content")) or _string(section.get("value"))
                if text:
                    texts.append(text)
        return "\n\n".join(texts)

    return ""


def _unique_word_count(text: str) -> int:
    return len({word.casefold() for word in re.findall(r"[^\W_]+", text)})


def _trim_doc_id(doc_id: str) -> str:
    value = doc_id
    if ":/" in value:
        value = value.split(":/", 1)[1]
    marker = "zdroje-z-tabulky/"
    if marker in value:
        value = value.split(marker, 1)[1]
    return value.lstrip("/")


_DOUBLED_SLASH_AFTER_HOST = re.compile(r"^(https?://[^/]+)//+")


def _collapse_leading_slashes(url: str) -> str:
    """``https://host//path`` -> ``https://host/path``: some stored URLs carry
    a doubled slash after the host."""

    return _DOUBLED_SLASH_AFTER_HOST.sub(r"\1/", url)


def _string(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _float(value: Any) -> float:
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value.strip())
        except ValueError:
            return 0.0
    return 0.0


def _page_number(value: Any) -> int | None:
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.isdigit():
        return int(value)
    return None


def _url_with_page(url: str, page_number: int | None) -> str:
    # Append a `#page=N` fragment so PDF links open at the cited page. Skip when
    # there is no page or the URL already carries a fragment (never double-append).
    if not url or not page_number or "#" in url:
        return url
    return f"{url}#page={page_number}"

