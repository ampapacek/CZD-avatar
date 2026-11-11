from __future__ import annotations

import importlib.util
import threading
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.retrieval import msearch
from app.retrieval import reranker as reranker_module
from app.retrieval.base import OptionSpec, Retriever
from app.retrieval.local import config as local_config


@dataclass(frozen=True, slots=True)
class RetrieverType:
    """One kind of retriever: how to read its config table and how to build it.

    ``parse_config`` turns the type's ``[[retrievers]]`` settings into its config
    object without importing anything heavy; ``build`` gets that object and
    imports what the type needs, so a server that never uses the type never
    loads it. ``requires`` are the modules ``build`` imports, which come with
    the ``extra`` of the project (``uv sync --extra <extra>``).
    """

    build: Callable[[Any], Retriever]
    parse_config: Callable[[Mapping[str, Any]], Any] = lambda raw: raw
    # Shown in messages ("Local retrieval is not enabled ...").
    label: str = ""
    discovers_collections: bool = False
    # Whether a collection on this retriever names a collection of the
    # retriever (``remote_id``); a local retriever is one corpus and does not.
    needs_remote_id: bool = False
    requires: tuple[str, ...] = ()
    extra: str = ""
    # The per-request options; each defaults to the config field of its name.
    options: tuple[OptionSpec, ...] = ()
    # Config fields that do not change an answer (credentials, timeouts): left
    # out of the answer-cache key.
    key_ignored: frozenset[str] = frozenset()


def missing_modules(modules: Sequence[str]) -> list[str]:
    """The ones of ``modules`` that are not installed, without importing them."""

    return [name for name in modules if importlib.util.find_spec(name) is None]


def missing_extras(entries: Sequence[RetrieverEntry], reranker: Any) -> list[str]:
    """What the configured retrievers and reranker need but is not installed,
    one sentence each, naming the extra to install."""

    problems = []
    for entry in entries:
        retriever_type = RETRIEVER_TYPES[entry.type]
        missing = missing_modules(retriever_type.requires)
        if missing:
            problems.append(
                f"retriever '{entry.id}' (type {entry.type}) needs the '{retriever_type.extra}' extra "
                f"({', '.join(missing)} not installed): run `uv sync --extra {retriever_type.extra}`."
            )
    if reranker is not None:
        missing = missing_modules(reranker_module.REQUIRES)
        if missing:
            problems.append(
                f"[reranker] needs the '{reranker_module.EXTRA}' extra ({', '.join(missing)} not installed): "
                f"run `uv sync --extra {reranker_module.EXTRA}`."
            )
    return problems


def _build_local(config: local_config.LocalConfig) -> Retriever:
    from app.retrieval.local.build import build_retriever

    return build_retriever(config)


RETRIEVER_TYPES: Mapping[str, RetrieverType] = {
    "msearch": RetrieverType(
        msearch.MSearchRetriever,
        parse_config=msearch.parse_config,
        label="mSearch",
        discovers_collections=True,
        needs_remote_id=True,
        options=msearch.OPTIONS,
        key_ignored=msearch.KEY_IGNORED,
    ),
    "local": RetrieverType(
        _build_local,
        parse_config=local_config.parse_config,
        label="Local",
        requires=local_config.REQUIRES,
        extra=local_config.EXTRA,
        options=local_config.OPTIONS,
        key_ignored=local_config.KEY_IGNORED,
    ),
}


@dataclass(frozen=True, slots=True)
class RetrieverEntry:
    """A ``[[retrievers]]`` table: its id, its type and the type's own config object."""

    id: str
    type: str
    config: Any = None


class Retrievers:
    """The configured retrievers by id, each built on first use."""

    def __init__(self, entries: Sequence[RetrieverEntry], types: Mapping[str, RetrieverType] = RETRIEVER_TYPES) -> None:
        self._entries = {entry.id: entry for entry in entries}
        self._types = types
        self._built: dict[str, Retriever] = {}
        self._lock = threading.Lock()

    def ids(self) -> list[str]:
        return list(self._entries)

    def type_names(self) -> list[str]:
        """The types of the configured retrievers, each once, in config order."""

        return list(dict.fromkeys(entry.type for entry in self._entries.values()))

    def discovering_ids(self) -> list[str]:
        """The retrievers that can list their collections."""

        return [entry.id for entry in self._entries.values() if self._type(entry).discovers_collections]

    def get(self, retriever_id: str) -> Retriever:
        with self._lock:
            if retriever_id not in self._built:
                entry = self._entries.get(retriever_id)
                if entry is None:
                    raise RuntimeError(f"Unknown retrieval backend: {retriever_id}")
                self._built[retriever_id] = self._type(entry).build(entry.config)
            return self._built[retriever_id]

    def list_collections(self, force_refresh: bool = False) -> list[dict[str, str]]:
        """The collections of every retriever that can list them, each with the
        id of the retriever that listed it under ``retriever``."""

        return [
            {**collection, "retriever": retriever_id}
            for retriever_id in self.discovering_ids()
            for collection in self.get(retriever_id).list_collections(force_refresh)
        ]

    def close(self) -> None:
        with self._lock:
            built, self._built = self._built, {}
        for retriever in built.values():
            close = getattr(retriever, "close", None)
            if callable(close):
                close()

    def _type(self, entry: RetrieverEntry) -> RetrieverType:
        return self._types[entry.type]
