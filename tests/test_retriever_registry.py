"""The retriever registry, and the pipeline choosing a retriever from it."""

import subprocess
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main
from app.config import get_settings
from app.instance import retrieval_top_k
from app.rag.pipeline import RAGPipeline
from app.retrieval.base import RetrievalParams, Snippet
from app.retrieval import registry
from app.retrieval import reranker as reranker_module
from app.retrieval.reranker import CrossEncoderReranker, RerankerConfig
from app.retrieval.registry import RetrieverEntry, Retrievers, RetrieverType
from tests.fake_retriever import FakeRetriever, fake_retrievers

ROOT = Path(__file__).resolve().parents[1]


class RetrieversTests(unittest.TestCase):
    def test_a_retriever_is_built_once_on_first_use(self) -> None:
        built = []

        def build(config):
            built.append(config)
            return FakeRetriever()

        retrievers = Retrievers(
            [RetrieverEntry("one", "kind", config="first"), RetrieverEntry("two", "kind", config="second")],
            {"kind": RetrieverType(build)},
        )

        self.assertEqual(retrievers.ids(), ["one", "two"])
        self.assertEqual(retrievers.type_names(), ["kind"])
        self.assertEqual(built, [])
        self.assertIs(retrievers.get("one"), retrievers.get("one"))
        # Built from its own entry's config.
        self.assertEqual(built, ["first"])

    def test_an_unknown_id_is_refused(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "Unknown retrieval backend: other"):
            fake_retrievers(one=FakeRetriever()).get("other")

    def test_collections_come_from_the_types_that_list_them_without_building_the_rest(self) -> None:
        lister = FakeRetriever(collections=[{"collection_id": "c1", "collection_name": "first", "last_modified": ""}])
        retrievers = Retrievers(
            [RetrieverEntry("lister", "listing"), RetrieverEntry("plain", "plain")],
            {
                "listing": RetrieverType(lambda _: lister, discovers_collections=True),
                "plain": RetrieverType(lambda _: self.fail("built a retriever that lists nothing")),
            },
        )

        collections = retrievers.list_collections(force_refresh=True)

        # Each collection says which retriever listed it.
        self.assertEqual(collections, [{"collection_id": "c1", "collection_name": "first", "last_modified": "", "retriever": "lister"}])
        self.assertEqual(lister.collection_refreshes, [True])

    def test_close_closes_only_what_was_built(self) -> None:
        used, unused = FakeRetriever(), FakeRetriever()
        retrievers = fake_retrievers(used=used, unused=unused)
        retrievers.get("used")

        retrievers.close()

        self.assertEqual((used.closed, unused.closed), (True, False))

    def test_the_app_loads_without_the_local_retrieval_libraries(self) -> None:
        # Qdrant, BM25, the embedding model, numpy and the PDF reader belong to
        # local retrieval and the reranker; a server that only uses mSearch
        # must never import them.
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / "instance.toml"
            fixture = (ROOT / "tests" / "fixtures" / "instance.toml").read_text(encoding="utf-8")
            start, end = fixture.index('[[retrievers]]\nid = "local"'), fixture.index("[[wps]]")
            local_collection = '[[wps.collections]]\nid = "wp1-local"\nlabel = "Místní index"\nretriever = "local"\n'
            config.write_text((fixture[:start] + fixture[end:]).replace(local_collection, ""), encoding="utf-8")
            script = (
                "import sys, tests.conftest\n"
                f"tests.conftest.TEST_ENV['INSTANCE_CONFIG_PATH'] = {str(config)!r}\n"
                "import app.main\n"
                "assert [entry.type for entry in app.main.instance_config().retrievers] == ['msearch']\n"
                "app.main.pipeline.retrievers.get('msearch')\n"
                "heavy = ('qdrant_client', 'rank_bm25', 'sentence_transformers', 'torch', 'pypdf', 'numpy')\n"
                "print(','.join(name for name in heavy if name in sys.modules))\n"
            )
            result = subprocess.run([sys.executable, "-c", script], cwd=ROOT, capture_output=True, text=True, check=False)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "")


class StartupExtrasTests(unittest.TestCase):
    """The app refuses to start when the config needs an extra that is not installed."""

    def load(self) -> str:
        with self.assertRaises(SystemExit) as raised:
            main._load_instance()
        return str(raised.exception.code)

    def test_a_retriever_whose_extra_is_missing(self) -> None:
        local = replace(registry.RETRIEVER_TYPES["local"], requires=("surely_not_installed_module",))
        with patch.dict(registry.RETRIEVER_TYPES, {"local": local}):
            message = self.load()

        self.assertIn("Cannot start:", message)
        self.assertIn("retriever 'local' (type local) needs the 'local' extra", message)
        self.assertIn("surely_not_installed_module not installed", message)
        self.assertIn("uv sync --extra local", message)

    def test_a_reranker_whose_extra_is_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / "instance.toml"
            fixture = (ROOT / "tests" / "fixtures" / "instance.toml").read_text(encoding="utf-8")
            config.write_text(fixture + '\n[reranker]\nmodel = "some/reranker"\n', encoding="utf-8")
            with patch.object(main.settings, "instance_config_path", config), patch.object(
                reranker_module, "REQUIRES", ("surely_not_installed_module",)
            ):
                message = self.load()

        self.assertIn("[reranker] needs the 'rerank' extra", message)
        self.assertIn("uv sync --extra rerank", message)

    def test_with_everything_installed_it_starts(self) -> None:
        main._load_instance()


class PipelineRetrieverChoiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.first, self.second = FakeRetriever(), FakeRetriever()
        self.pipeline = RAGPipeline(get_settings(), retrievers=fake_retrievers(msearch=self.first, local=self.second))

    def test_the_named_retriever_gets_the_query_collection_and_options(self) -> None:
        options = {"mode": "semantic", "rescore": True, "min_score": 0.4}

        self.pipeline.retrieve_candidates(
            "q", RetrievalParams(retriever="local", collection="chosen", top_k=5, options=options)
        )

        self.assertEqual(self.first.calls, [])
        (call,) = self.second.calls
        self.assertEqual((call["query"], call["collection"], call["limit"]), ("q", "chosen", 5))
        self.assertEqual(call["options"], options)

    def test_the_configured_retriever_is_the_default(self) -> None:
        self.pipeline.retrieve_candidates("q", RetrievalParams(top_k=5))

        self.assertEqual(len(self.first.calls), 1)
        self.assertEqual(self.second.calls, [])

    def test_reranking_asks_for_the_larger_candidate_pool(self) -> None:
        # The model is never loaded: only the first stage runs here.
        self.pipeline.reranker = CrossEncoderReranker(RerankerConfig(model="stub"), model=object())

        self.pipeline.retrieve_candidates(
            "q", RetrievalParams(top_k=5, rerank_enabled=True, rerank_weight=1.0, rerank_candidates=40)
        )

        self.assertEqual(self.first.calls[0]["limit"], 40)

    def test_top_k_zero_asks_no_retriever(self) -> None:
        candidates = self.pipeline.retrieve_candidates("q", RetrievalParams(top_k=0))

        self.assertEqual(candidates.candidates, [])
        self.assertEqual(self.first.calls, [])

    def test_an_unknown_retriever_is_an_error(self) -> None:
        with self.assertRaises(RuntimeError):
            self.pipeline.retrieve_candidates("q", RetrievalParams(retriever="other", top_k=5))


class RequestToRetrieverTests(unittest.TestCase):
    """The flat request fields reach the retriever as collection, limit and options."""

    def retrieve(self, body: dict) -> tuple[dict, dict]:
        retriever = main.pipeline.retrievers.get("msearch")
        retriever.snippets = [Snippet(id="c1", text="text", metadata={"title": "Doc"}, score=0.9)]
        response = TestClient(main.app).post("/retrieve", json={"question": "q", **body})
        self.assertEqual(response.status_code, 200, response.text)
        (call,) = retriever.calls
        return call, response.json()

    def test_settings_offer_the_registered_retrievers(self) -> None:
        payload = TestClient(main.app).get("/settings").json()

        self.assertEqual(payload["retrieval_backends"], ["msearch", "local"])

    def test_every_retrieval_field_is_passed_on(self) -> None:
        call, payload = self.retrieve(
            {
                "top_k": 4,
                "retrieval_backend": "msearch",
                "msearch_collection": "chosen",
                "msearch_mode": "semantic",
                "msearch_min_confidence": 0.4,
                "msearch_rescore": True,
                "min_score": 0.1,
                "min_relative_score": 0.2,
                "dense_weight": 0.6,
                "bm25_weight": 0.4,
            }
        )

        self.assertEqual(
            call,
            {
                "query": "q",
                "collection": "chosen",
                "limit": 4,
                "options": {
                    "mode": "semantic",
                    "min_confidence": 0.4,
                    "rescore": True,
                    "min_score": 0.1,
                    "min_relative_score": 0.2,
                    "dense_weight": 0.6,
                    "bm25_weight": 0.4,
                },
            },
        )
        self.assertEqual([chunk["chunk_id"] for chunk in payload["retrieved_chunks"]], ["c1"])
        self.assertEqual(payload["retrieved_chunks"][0]["citation_id"], "Z1")

    def test_omitted_fields_leave_the_defaults_to_the_retriever(self) -> None:
        call, _ = self.retrieve({})

        # The WP's default collection (the default WP here).
        self.assertEqual((call["collection"], call["limit"]), ("00000000-0000-4000-8000-000000000001", retrieval_top_k()))
        self.assertEqual(
            call["options"],
            {
                "mode": None,
                "min_confidence": None,
                "rescore": None,
                "min_score": None,
                "min_relative_score": None,
                "dense_weight": 0.7,
                "bm25_weight": 0.3,
            },
        )


if __name__ == "__main__":
    unittest.main()
