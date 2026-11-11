"""An in-memory retriever, so tests exercise retrieval without mSearch or Qdrant."""

from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import Any

from app.retrieval.base import Snippet, filter_by_thresholds
from app.retrieval.registry import RetrieverEntry, Retrievers, RetrieverType


class FakeRetriever:
    """Returns the snippets it was given and remembers what it was asked."""

    def __init__(self, snippets: list[Snippet] | None = None, collections: list[dict[str, str]] | None = None):
        self.snippets = snippets or []
        self.collections = collections or []
        self.calls: list[dict[str, Any]] = []
        self.collection_refreshes: list[bool] = []
        self.closed = False

    def retrieve(
        self,
        query: str,
        *,
        collection: str | None,
        limit: int,
        options: Mapping[str, Any],
    ) -> list[Snippet]:
        self.calls.append({"query": query, "collection": collection, "limit": limit, "options": dict(options)})
        snippets = copy.deepcopy(self.snippets)
        return filter_by_thresholds(snippets, options.get("min_score"), options.get("min_relative_score"))[:limit]

    def list_collections(self, force_refresh: bool = False) -> list[dict[str, str]]:
        self.collection_refreshes.append(force_refresh)
        return [dict(collection) for collection in self.collections]

    def close(self) -> None:
        self.closed = True


def fake_retrievers(**retrievers: FakeRetriever) -> Retrievers:
    """A registry holding the given retrievers under the given ids."""

    return Retrievers(
        [RetrieverEntry(retriever_id, type=retriever_id) for retriever_id in retrievers],
        {
            retriever_id: RetrieverType(lambda _config, retriever=retriever: retriever, discovers_collections=True)
            for retriever_id, retriever in retrievers.items()
        },
    )
