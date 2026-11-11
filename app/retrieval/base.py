from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass(slots=True)
class Snippet:
    """One retrieved passage, as every retriever returns it.

    JSON still calls it a chunk (``chunk_id``, ``retrieved_chunks``); in the
    code a chunk is only what local ingestion cuts a document into.
    """

    id: str
    text: str
    # Where it comes from (title, url, page_number, source_kind, ...); sent to
    # the browser as it is.
    metadata: dict[str, Any] = field(default_factory=dict)
    score: float = 0.0
    citation_id: str = ""
    dense_score: float | None = None
    bm25_score: float | None = None
    rerank_score: float | None = None

    def as_chunk(self) -> dict[str, Any]:
        """The ``RetrievedChunk`` JSON of this snippet."""

        return {
            "citation_id": self.citation_id,
            "chunk_id": self.id,
            "text": self.text,
            "metadata": self.metadata,
            "score": self.score,
            "dense_score": self.dense_score,
            "bm25_score": self.bm25_score,
            "rerank_score": self.rerank_score,
        }

    def as_source(self) -> dict[str, Any]:
        """The ``Source`` JSON of this snippet: what the sources list shows."""

        source = {
            name: self.metadata.get(name)
            for name in (
                "source_kind",
                "title",
                "source_path",
                "source_path_display",
                "page_number",
                "url",
                "document_url",
                "source_url",
                "source_name",
                "source_citation",
            )
        }
        return {"citation_id": self.citation_id, "chunk_id": self.id, **source, "score": self.score}


class Retriever(Protocol):
    """One source of snippets. mSearch, local retrieval and the test fake implement it.

    A retriever may also offer ``list_collections(force_refresh=False)``, the
    collections it can search as ``{collection_id, collection_name,
    last_modified}``, and ``close()``. Its type says so in the registry.
    """

    def retrieve(
        self,
        query: str,
        *,
        collection: str | None,
        limit: int,
        options: Mapping[str, Any],
    ) -> list[Snippet]:
        """Up to ``limit`` snippets for ``query``, best first, citations numbered Z1..Zn.

        ``collection`` None means the retriever's own default. ``options`` are
        the per-request settings; a retriever reads the ones it knows, and a
        missing or None option means its configured default.
        """
        ...


@dataclass(frozen=True, slots=True)
class RetrievalParams:
    """What one request asks of retrieval. None means the server default."""

    retriever: str | None = None
    collection: str | None = None
    top_k: int | None = None
    options: Mapping[str, Any] = field(default_factory=dict)
    rerank_enabled: bool | None = None
    rerank_weight: float | None = None
    rerank_candidates: int | None = None


class OptionError(ValueError):
    """A request's retrieval option is unknown or out of range."""


@dataclass(frozen=True, slots=True)
class OptionSpec:
    """One per-request option of a retriever type, as ``/settings`` describes it
    and the browser renders it.

    Its default is the field of the same name in the retriever's config, so a
    server sets it in the instance config. ``shown`` False: accepted from the
    API, not drawn by the browser.
    """

    name: str
    label: str
    # "number", "boolean" or "choice".
    kind: str
    minimum: float | None = None
    maximum: float | None = None
    step: float | None = None
    choices: tuple[str, ...] = ()
    # A number option whose default may be None (nothing sent, the service's own default).
    nullable: bool = False
    shown: bool = True
    # Shown under the control.
    note: str = ""
    # A boolean option: shown while it is on.
    warning: str = ""

    def check(self, value: Any) -> Any:
        """``value`` as the retriever gets it; raise OptionError."""

        if value is None:
            if self.nullable:
                return None
            raise OptionError(f"Option '{self.name}' must not be null.")
        if self.kind == "boolean":
            if isinstance(value, bool):
                return value
            raise OptionError(f"Option '{self.name}' must be true or false.")
        if self.kind == "choice":
            if value in self.choices:
                return value
            raise OptionError(f"Option '{self.name}' must be one of {', '.join(self.choices)}.")
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise OptionError(f"Option '{self.name}' must be a number.")
        if (self.minimum is not None and value < self.minimum) or (self.maximum is not None and value > self.maximum):
            raise OptionError(f"Option '{self.name}' must be between {self.minimum} and {self.maximum}.")
        return float(value)

    def payload(self, default: Any) -> dict[str, Any]:
        """The descriptor ``/settings`` serves, with this retriever's default."""

        described = {
            "name": self.name,
            "label": self.label,
            "kind": self.kind,
            "default": default,
            "shown": self.shown,
        }
        if self.kind == "number":
            described.update(minimum=self.minimum, maximum=self.maximum, step=self.step, nullable=self.nullable)
        if self.choices:
            described["choices"] = list(self.choices)
        if self.note:
            described["note"] = self.note
        if self.warning:
            described["warning"] = self.warning
        return described


# The score thresholds of filter_by_thresholds, shared by the types that use it.
MIN_SCORE_OPTION = OptionSpec("min_score", "Min. skóre", "number", 0.0, 1.0, 0.05, shown=False)
MIN_RELATIVE_SCORE_OPTION = OptionSpec(
    "min_relative_score",
    "Min. vůči nejlepšímu",
    "number",
    0.0,
    1.0,
    0.05,
    note="Ponechá jen výsledky dostatečně blízké nejlepšímu nalezenému dokumentu.",
)


def option(options: Mapping[str, Any], name: str, default: Any) -> Any:
    value = options.get(name)
    return default if value is None else value


def filter_by_thresholds(
    snippets: list[Snippet],
    min_score: float | None,
    min_relative_score: float | None,
) -> list[Snippet]:
    """Rank by score, drop what is under either threshold, number the citations.

    ``min_relative_score`` is a fraction of the best score. ``None`` turns a
    threshold off.
    """

    if not snippets:
        return []
    ranked = sorted(snippets, key=lambda snippet: snippet.score, reverse=True)
    best_score = ranked[0].score
    if min_score is not None:
        ranked = [snippet for snippet in ranked if snippet.score >= min_score]
    if min_relative_score is not None and best_score > 0:
        threshold = best_score * min_relative_score
        ranked = [snippet for snippet in ranked if snippet.score >= threshold]
    for index, snippet in enumerate(ranked, start=1):
        snippet.citation_id = f"Z{index}"
    return ranked
