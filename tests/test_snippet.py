import unittest

from app.models import RetrievedChunk, Source
from app.retrieval.base import Snippet, filter_by_thresholds


class SnippetJsonTests(unittest.TestCase):
    """A snippet goes to the browser under the JSON names of a chunk."""

    def setUp(self) -> None:
        self.snippet = Snippet(
            id="doc-1",
            text="Text.",
            metadata={"title": "Kniha", "url": "https://example.test/kniha", "page_number": 3, "budget_status": "used"},
            score=0.8,
            citation_id="Z1",
            dense_score=0.8,
        )

    def test_chunk_json_carries_the_whole_snippet(self) -> None:
        self.assertEqual(
            self.snippet.as_chunk(),
            {
                "citation_id": "Z1",
                "chunk_id": "doc-1",
                "text": "Text.",
                "metadata": self.snippet.metadata,
                "score": 0.8,
                "dense_score": 0.8,
                "bm25_score": None,
                "rerank_score": None,
            },
        )
        self.assertEqual(set(self.snippet.as_chunk()), set(RetrievedChunk.model_fields))

    def test_source_json_lists_where_the_snippet_comes_from(self) -> None:
        source = self.snippet.as_source()

        self.assertEqual(set(source), set(Source.model_fields))
        self.assertEqual(
            (source["citation_id"], source["chunk_id"], source["title"], source["url"], source["page_number"]),
            ("Z1", "doc-1", "Kniha", "https://example.test/kniha", 3),
        )
        self.assertEqual((source["score"], source["source_kind"]), (0.8, None))


class ThresholdFilterTests(unittest.TestCase):
    def filter(self, min_score: float | None, min_relative_score: float | None) -> list[tuple[str, str]]:
        snippets = [Snippet(id=name, text="", score=score) for name, score in (("b", 0.5), ("a", 0.9), ("c", 0.2))]
        return [(s.id, s.citation_id) for s in filter_by_thresholds(snippets, min_score, min_relative_score)]

    def test_ranks_by_score_and_numbers_the_citations(self) -> None:
        self.assertEqual(self.filter(None, None), [("a", "Z1"), ("b", "Z2"), ("c", "Z3")])

    def test_drops_what_is_under_the_absolute_or_the_relative_threshold(self) -> None:
        self.assertEqual(self.filter(0.3, None), [("a", "Z1"), ("b", "Z2")])
        # Relative to the best score: 0.9 * 0.6 = 0.54.
        self.assertEqual(self.filter(None, 0.6), [("a", "Z1")])
        self.assertEqual(self.filter(0.95, None), [])


if __name__ == "__main__":
    unittest.main()
