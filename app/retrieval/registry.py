from __future__ import annotations

import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from app.config import Settings
from app.retrieval.base import Retriever
from app.retrieval.msearch import MSearchRetriever


@dataclass(frozen=True, slots=True)
class RetrieverType:
    # Anything heavy a type needs is imported inside ``build``, so a server that
    # never uses the type never loads it.
    build: Callable[[Settings], Retriever]
    discovers_collections: bool = False


def _build_local(settings: Settings) -> Retriever:
    from app.retrieval.local import build_retriever

    return build_retriever(settings)


RETRIEVER_TYPES: Mapping[str, RetrieverType] = {
    "msearch": RetrieverType(MSearchRetriever, discovers_collections=True),
    "local": RetrieverType(_build_local),
}


class Retrievers:
    """The configured retrievers by id, each built on first use.

    Until retrievers are declared in the instance config there is one per type,
    and its id is the type's name.
    """

    def __init__(self, settings: Settings, types: Mapping[str, RetrieverType] = RETRIEVER_TYPES) -> None:
        self._settings = settings
        self._types = types
        self._built: dict[str, Retriever] = {}
        self._lock = threading.Lock()

    def ids(self) -> list[str]:
        return list(self._types)

    def get(self, retriever_id: str) -> Retriever:
        with self._lock:
            if retriever_id not in self._built:
                if retriever_id not in self._types:
                    raise RuntimeError(f"Unknown retrieval backend: {retriever_id}")
                self._built[retriever_id] = self._types[retriever_id].build(self._settings)
            return self._built[retriever_id]

    def list_collections(self, force_refresh: bool = False) -> list[dict[str, str]]:
        """The collections of every retriever that can list them."""

        return [
            collection
            for retriever_id, retriever_type in self._types.items()
            if retriever_type.discovers_collections
            for collection in self.get(retriever_id).list_collections(force_refresh)
        ]

    def close(self) -> None:
        with self._lock:
            built, self._built = self._built, {}
        for retriever in built.values():
            close = getattr(retriever, "close", None)
            if callable(close):
                close()
