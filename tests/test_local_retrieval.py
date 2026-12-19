"""Local retrieval (dense + BM25) and ingestion, without torch.

The embedding model is the only part replaced: a stub that turns a text into a
small keyword vector. BM25, the chunk catalog and, for ingestion, a real Qdrant
store in a temporary directory are the production code.
"""

import json
import tempfile
import unittest
from pathlib import Path

import pytest

# Local retrieval comes with the 'local' extra (uv sync --extra local).
for _module in ("qdrant_client", "rank_bm25", "numpy"):
    pytest.importorskip(_module)

from app.retrieval.local.build import build_retriever  # noqa: E402
from app.retrieval.local.config import parse_config  # noqa: E402
from app.retrieval.local.hybrid import HybridRetriever  # noqa: E402
from app.retrieval.local.ingest import ingest  # noqa: E402

CATALOG = [
    {"chunk_id": "a", "text": "Husité a táborité", "metadata": {"title": "Husité"}},
    {"chunk_id": "b", "text": "Karel čtvrtý", "metadata": {"title": "Karel IV."}},
    {"chunk_id": "c", "text": "Normalizace a Husák", "metadata": {"title": "Normalizace"}},
    {"chunk_id": "d", "text": "Barokní architektura", "metadata": {"title": "Baroko"}},
]
# What the vector store returns for any query: a > b > c, and never d.
DENSE_HITS = [
    {"chunk_id": "a", "text": "Husité a táborité", "metadata": {"title": "Husité"}, "score": 0.9},
    {"chunk_id": "b", "text": "Karel čtvrtý", "metadata": {"title": "Karel IV."}, "score": 0.5},
    {"chunk_id": "c", "text": "Normalizace a Husák", "metadata": {"title": "Normalizace"}, "score": 0.1},
]


class _KeywordEmbeddings:
    """One dimension per keyword, plus a constant one so no vector is zero."""

    keywords = ("husit", "karel", "normalizac")
    dimension = len(keywords) + 1

    def embed_query(self, text: str) -> list[float]:
        lowered = text.lower()
        return [1.0 if keyword in lowered else 0.0 for keyword in self.keywords] + [0.1]

    def embed_texts(self, texts: list[str]) -> list[list[float]]:
        return [self.embed_query(text) for text in texts]


class _FixedVectorStore:
    def search(self, query_vector: list[float], limit: int) -> list[dict]:
        return [dict(hit) for hit in DENSE_HITS][:limit]


class HybridRetrievalTests(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.catalog_path = Path(folder.name) / "chunks.jsonl"
        self.catalog_path.write_text("\n".join(json.dumps(record) for record in CATALOG), encoding="utf-8")
        self.retriever = self.build()

    def build(self, **defaults) -> HybridRetriever:
        return HybridRetriever(_KeywordEmbeddings(), _FixedVectorStore(), self.catalog_path, **defaults)

    def retrieve(self, query: str, top_k: int = 10, **options) -> list[dict]:
        return self.retriever.retrieve(query, collection=None, limit=top_k, options=options)

    def test_blends_normalized_dense_and_bm25_scores(self) -> None:
        # Dense scores normalize to a=1.0, b=0.5, c=0.0; BM25 finds only c (1.0).
        records = self.retrieve("normalizace")

        self.assertEqual([record.id for record in records], ["a", "b", "c"])
        self.assertEqual([record.citation_id for record in records], ["Z1", "Z2", "Z3"])
        for record, score in zip(records, (0.7, 0.35, 0.3), strict=True):
            self.assertAlmostEqual(record.score, score)
        self.assertEqual([(record.dense_score, record.bm25_score) for record in records],
                         [(1.0, 0.0), (0.5, 0.0), (0.0, 1.0)])
        self.assertEqual(records[0].metadata, {"title": "Husité"})

    def test_bm25_only_hit_joins_the_dense_hits(self) -> None:
        records = self.retrieve("barokní")

        self.assertEqual([record.id for record in records], ["a", "b", "d", "c"])
        baroque = records[2]
        self.assertAlmostEqual(baroque.score, 0.3)
        self.assertEqual((baroque.dense_score, baroque.bm25_score), (0.0, 1.0))
        self.assertEqual(baroque.metadata, {"title": "Baroko"})

    def test_weights_are_normalized_and_fall_back_when_zero(self) -> None:
        expected = [record.score for record in self.retrieve("normalizace")]

        for weights in ({"dense_weight": 7, "bm25_weight": 3}, {"dense_weight": 0, "bm25_weight": 0}):
            with self.subTest(**weights):
                scores = [record.score for record in self.retrieve("normalizace", **weights)]
                for score, wanted in zip(scores, expected, strict=True):
                    self.assertAlmostEqual(score, wanted)

    def test_bm25_weight_alone_ranks_by_keywords(self) -> None:
        records = self.retrieve("normalizace", dense_weight=0, bm25_weight=1)

        self.assertEqual(records[0].id, "c")
        self.assertAlmostEqual(records[0].score, 1.0)

    def test_thresholds_drop_weak_hits(self) -> None:
        # Scores are a=0.7, b=0.35, c=0.3.
        absolute = self.retrieve("normalizace", min_score=0.32)
        relative = self.retrieve("normalizace", min_relative_score=0.6)

        self.assertEqual([record.id for record in absolute], ["a", "b"])
        self.assertEqual([record.id for record in relative], ["a"])

    def test_configured_thresholds_apply_unless_the_request_sets_them(self) -> None:
        self.retriever = self.build(min_score=0.32)

        self.assertEqual([record.id for record in self.retrieve("normalizace")], ["a", "b"])
        self.assertEqual([record.id for record in self.retrieve("normalizace", min_score=0)], ["a", "b", "c"])

    def test_top_k_truncates_and_zero_retrieves_nothing(self) -> None:
        self.assertEqual([record.id for record in self.retrieve("normalizace", top_k=2)], ["a", "b"])
        self.assertEqual(self.retrieve("normalizace", top_k=0), [])


class IngestThenRetrieveTests(unittest.TestCase):
    def test_ingested_documents_are_found_by_local_retrieval(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        raw = root / "raw"
        raw.mkdir()
        (raw / "husite.md").write_text(
            "---\ntitle: Husitské války\nurl: https://example.test/husite\n---\n\nHusité bojovali u Lipan.",
            encoding="utf-8",
        )
        (raw / "karel.md").write_text("# Karel IV.\n\nKarel založil univerzitu.", encoding="utf-8")
        config = parse_config(
            {
                "qdrant_path": str(root / "qdrant"),
                "qdrant_collection": "test_chunks",
                "catalog_path": str(root / "processed" / "chunks.jsonl"),
                "embedding_model": "stub",
                "min_score": 0,
                "min_relative_score": 0,
            }
        )
        embeddings = _KeywordEmbeddings()

        result = ingest(config, raw, embeddings=embeddings)

        self.assertEqual(result, {"documents_loaded": 2, "chunks_indexed": 2, "collection": "test_chunks"})
        catalog = [json.loads(line) for line in config.catalog_path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(sorted(record["metadata"]["title"] for record in catalog), ["Husitské války", "Karel IV."])

        retriever = build_retriever(config, embeddings=embeddings)
        self.addCleanup(retriever.close)
        records = retriever.retrieve("Kdo byli husité?", collection=None, limit=1, options={})

        self.assertEqual(len(records), 1)
        self.assertEqual(records[0].citation_id, "Z1")
        self.assertEqual(records[0].text, "Husité bojovali u Lipan.")
        self.assertEqual(records[0].metadata["title"], "Husitské války")
        self.assertEqual(records[0].metadata["url"], "https://example.test/husite")


if __name__ == "__main__":
    unittest.main()
