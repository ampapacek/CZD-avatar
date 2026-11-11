from __future__ import annotations

import math
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from rank_bm25 import BM25Okapi

from app.retrieval.local.catalog import load_chunk_catalog
from app.retrieval.local.embeddings import EmbeddingProvider
from app.retrieval.local.vector_store import QdrantVectorStore
from app.retrieval.base import Snippet, filter_by_thresholds, option


TOKEN_RE = re.compile(r"[\wÁ-ž]+", flags=re.UNICODE)


class HybridRetriever:
    """Dense Qdrant retrieval plus BM25 over the persisted chunk catalog."""

    def __init__(
        self,
        embeddings: EmbeddingProvider,
        vector_store: QdrantVectorStore,
        catalog_path: Path,
        *,
        min_score: float | None = None,
        min_relative_score: float | None = None,
        dense_weight: float = 0.7,
        bm25_weight: float = 0.3,
    ) -> None:
        self.embeddings = embeddings
        self.vector_store = vector_store
        self.catalog_path = catalog_path
        self.min_score = min_score
        self.min_relative_score = min_relative_score
        self.dense_weight = dense_weight
        self.bm25_weight = bm25_weight
        self._catalog: list[dict[str, Any]] | None = None
        self._bm25: BM25Okapi | None = None

    def retrieve(
        self,
        query: str,
        *,
        collection: str | None,
        limit: int,
        options: Mapping[str, Any],
    ) -> list[Snippet]:
        """Options: ``dense_weight``, ``bm25_weight``, ``min_score`` and
        ``min_relative_score``. There is one corpus, so ``collection`` is ignored."""

        if limit <= 0:
            return []

        dense_weight, bm25_weight = _normalize_weights(
            option(options, "dense_weight", self.dense_weight), option(options, "bm25_weight", self.bm25_weight)
        )
        dense_limit = limit * 3
        dense = self.vector_store.search(self.embeddings.embed_query(query), limit=dense_limit)
        bm25 = self._bm25_search(query, limit=dense_limit)

        merged: dict[str, Snippet] = {}
        for hit in _normalize_scores(dense):
            merged[hit["chunk_id"]] = _snippet(hit, score=dense_weight * hit["score"], dense_score=hit["score"])

        for hit in _normalize_scores(bm25):
            existing = merged.get(hit["chunk_id"])
            if existing:
                existing.score += bm25_weight * hit["score"]
                existing.bm25_score = hit["score"]
            else:
                merged[hit["chunk_id"]] = _snippet(hit, score=bm25_weight * hit["score"], bm25_score=hit["score"])

        return filter_by_thresholds(
            list(merged.values()),
            option(options, "min_score", self.min_score),
            option(options, "min_relative_score", self.min_relative_score),
        )[:limit]

    def close(self) -> None:
        self.vector_store.close()

    def _bm25_search(self, question: str, limit: int) -> list[dict[str, Any]]:
        catalog = self._load_catalog()
        if not catalog:
            return []
        bm25 = self._load_bm25()
        scores = bm25.get_scores(_tokenize(question))
        ranked_indices = sorted(range(len(scores)), key=lambda idx: scores[idx], reverse=True)[:limit]
        results = []
        for idx in ranked_indices:
            score = float(scores[idx])
            if score <= 0:
                continue
            record = catalog[idx]
            results.append(
                {
                    "chunk_id": record["chunk_id"],
                    "text": record["text"],
                    "metadata": record.get("metadata", {}),
                    "score": score,
                }
            )
        return results

    def _load_catalog(self) -> list[dict[str, Any]]:
        if self._catalog is None:
            self._catalog = load_chunk_catalog(self.catalog_path)
        return self._catalog

    def _load_bm25(self) -> BM25Okapi:
        if self._bm25 is None:
            tokenized = [_tokenize(record["text"]) for record in self._load_catalog()]
            self._bm25 = BM25Okapi(tokenized)
        return self._bm25


def _snippet(hit: dict[str, Any], *, score: float, dense_score: float = 0.0, bm25_score: float = 0.0) -> Snippet:
    return Snippet(
        id=hit["chunk_id"],
        text=hit["text"],
        metadata=hit.get("metadata", {}),
        score=score,
        dense_score=dense_score,
        bm25_score=bm25_score,
    )


def _tokenize(text: str) -> list[str]:
    return [match.group(0).lower() for match in TOKEN_RE.finditer(text)]


def _normalize_scores(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not records:
        return []
    scores = [float(record.get("score") or 0.0) for record in records]
    max_score = max(scores)
    min_score = min(scores)
    normalized = []
    for record, score in zip(records, scores, strict=True):
        item = dict(record)
        if math.isclose(max_score, min_score):
            item["score"] = 1.0 if max_score > 0 else 0.0
        else:
            item["score"] = (score - min_score) / (max_score - min_score)
        normalized.append(item)
    return normalized


def _normalize_weights(dense_weight: float, bm25_weight: float) -> tuple[float, float]:
    total = dense_weight + bm25_weight
    if total <= 0:
        return 0.7, 0.3
    return dense_weight / total, bm25_weight / total

