from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol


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
    ) -> list[dict[str, Any]]:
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


def option(options: Mapping[str, Any], name: str, default: Any) -> Any:
    value = options.get(name)
    return default if value is None else value


def filter_by_thresholds(
    records: list[dict[str, Any]],
    min_score: float | None,
    min_relative_score: float | None,
) -> list[dict[str, Any]]:
    """Rank by score, drop what is under either threshold, number the citations.

    ``min_relative_score`` is a fraction of the best score. ``None`` turns a
    threshold off.
    """

    if not records:
        return []
    ranked = sorted(records, key=lambda item: float(item.get("score") or 0.0), reverse=True)
    best_score = float(ranked[0].get("score") or 0.0)
    filtered = ranked
    if min_score is not None:
        filtered = [record for record in filtered if float(record.get("score") or 0.0) >= min_score]
    if min_relative_score is not None and best_score > 0:
        threshold = best_score * min_relative_score
        filtered = [record for record in filtered if float(record.get("score") or 0.0) >= threshold]
    for index, record in enumerate(filtered, start=1):
        record["citation_id"] = f"Z{index}"
    return filtered
