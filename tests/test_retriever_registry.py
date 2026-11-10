"""The retriever registry, and the pipeline choosing a retriever from it."""

import subprocess
import sys
import unittest
from pathlib import Path

from app.config import get_settings
from app.rag.pipeline import RAGPipeline
from app.retrieval.registry import Retrievers, RetrieverType
from tests.fake_retriever import FakeRetriever, fake_retrievers

ROOT = Path(__file__).resolve().parents[1]


class RetrieversTests(unittest.TestCase):
    def test_a_retriever_is_built_once_on_first_use(self) -> None:
        built = []

        def build(settings):
            built.append(settings)
            return FakeRetriever()

        retrievers = Retrievers(get_settings(), {"one": RetrieverType(build), "two": RetrieverType(build)})

        self.assertEqual(retrievers.ids(), ["one", "two"])
        self.assertEqual(built, [])
        self.assertIs(retrievers.get("one"), retrievers.get("one"))
        self.assertEqual(built, [get_settings()])

    def test_an_unknown_id_is_refused(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "Unknown retrieval backend: other"):
            fake_retrievers(one=FakeRetriever()).get("other")

    def test_collections_come_from_the_types_that_list_them_without_building_the_rest(self) -> None:
        lister = FakeRetriever(collections=[{"collection_id": "c1", "collection_name": "first", "last_modified": ""}])
        retrievers = Retrievers(
            get_settings(),
            {
                "lister": RetrieverType(lambda _: lister, discovers_collections=True),
                "plain": RetrieverType(lambda _: self.fail("built a retriever that lists nothing")),
            },
        )

        collections = retrievers.list_collections(force_refresh=True)

        self.assertEqual([collection["collection_id"] for collection in collections], ["c1"])
        self.assertEqual(lister.collection_refreshes, [True])

    def test_close_closes_only_what_was_built(self) -> None:
        used, unused = FakeRetriever(), FakeRetriever()
        retrievers = fake_retrievers(used=used, unused=unused)
        retrievers.get("used")

        retrievers.close()

        self.assertEqual((used.closed, unused.closed), (True, False))

    def test_the_app_loads_without_the_local_retrieval_libraries(self) -> None:
        # Qdrant, BM25, the embedding model and the PDF reader belong to local
        # retrieval; a server that only uses mSearch must never import them.
        script = (
            "import sys, tests.conftest, app.main\n"
            "app.main.pipeline.retrievers.get('msearch')\n"
            "heavy = ('qdrant_client', 'rank_bm25', 'sentence_transformers', 'torch', 'pypdf')\n"
            "print(','.join(name for name in heavy if name in sys.modules))\n"
        )
        result = subprocess.run([sys.executable, "-c", script], cwd=ROOT, capture_output=True, text=True, check=False)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "")


class PipelineRetrieverChoiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.first, self.second = FakeRetriever(), FakeRetriever()
        self.pipeline = RAGPipeline(get_settings(), retrievers=fake_retrievers(msearch=self.first, local=self.second))

    def test_the_named_retriever_gets_the_query_collection_and_options(self) -> None:
        self.pipeline.retrieve_candidates(
            "q",
            top_k=5,
            retrieval_backend="local",
            msearch_collection="chosen",
            msearch_mode="semantic",
            msearch_rescore=True,
            min_score=0.4,
            dense_weight=0.9,
            bm25_weight=0.1,
        )

        self.assertEqual(self.first.calls, [])
        (call,) = self.second.calls
        self.assertEqual((call["query"], call["collection"], call["limit"]), ("q", "chosen", 5))
        self.assertEqual(
            call["options"],
            {
                "mode": "semantic",
                "min_confidence": None,
                "rescore": True,
                "min_score": 0.4,
                "min_relative_score": None,
                "dense_weight": 0.9,
                "bm25_weight": 0.1,
            },
        )

    def test_the_configured_retriever_is_the_default(self) -> None:
        self.pipeline.retrieve_candidates("q", top_k=5)

        self.assertEqual(len(self.first.calls), 1)
        self.assertEqual(self.second.calls, [])

    def test_reranking_asks_for_the_larger_candidate_pool(self) -> None:
        self.pipeline.retrieve_candidates("q", top_k=5, rerank_enabled=True, rerank_weight=1.0, rerank_candidates=40)

        self.assertEqual(self.first.calls[0]["limit"], 40)

    def test_top_k_zero_asks_no_retriever(self) -> None:
        candidates = self.pipeline.retrieve_candidates("q", top_k=0)

        self.assertEqual(candidates.candidates, [])
        self.assertEqual(self.first.calls, [])

    def test_an_unknown_retriever_is_an_error(self) -> None:
        with self.assertRaises(RuntimeError):
            self.pipeline.retrieve_candidates("q", top_k=5, retrieval_backend="other")


if __name__ == "__main__":
    unittest.main()
