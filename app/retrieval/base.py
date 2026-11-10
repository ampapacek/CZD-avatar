from __future__ import annotations

from typing import Any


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
