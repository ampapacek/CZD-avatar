"""From a request's ``retrieval`` object to the retriever, collection and options it runs with."""

import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import instance as app_instance
from app import main
from app.api import deps
from app.models import RetrievalRequest
from app.retrieval.base import OptionError, Snippet
from app.retrieval.reranker import RerankerConfig
from app.retrieval.resolve import RetrievalRefused, resolve, retrievers_payload
from tests.fake_retriever import FakeRetriever, fake_retrievers


def _msearch(retriever_id: str, **more: object) -> dict:
    return {
        "id": retriever_id,
        "type": "msearch",
        "base_url": "https://m.test",
        "username_env": "U",
        "password_env": "P",
        **more,
    }


def _prompts(wp_id: str) -> list[dict]:
    return [{"id": f"{wp_id}-p", "name": "P", "system_prompt": "S", "user_prompt_template": "{question}"}]


CONFIG = {
    "retrieval": {"top_k": 7},
    "retrievers": [
        _msearch("main", min_relative_score=0.5),
        _msearch("archive"),
        {"id": "index", "type": "local", "qdrant_path": "q", "qdrant_collection": "c", "catalog_path": "c.jsonl", "embedding_model": "e"},
    ],
    "wps": [
        {
            "id": "A",
            "default_collection": "a-docs",
            "collections": [
                {"id": "a-old", "retriever": "archive", "remote_id": "old-a"},
                {"id": "a-docs", "retriever": "main", "remote_id": "docs-a"},
                {"id": "a-local", "retriever": "index"},
            ],
            "prompts": _prompts("a"),
        },
        {
            "id": "B",
            "collections": [{"id": "b-docs", "retriever": "archive", "remote_id": "docs-b"}],
            "prompts": _prompts("b"),
        },
        {
            "id": "C",
            "collection_prefix": "c",
            "collections": [{"id": "c-docs", "retriever": "archive", "remote_id": "docs-c"}],
            "prompts": _prompts("c"),
        },
    ],
}


def _live(retriever: str, collection_id: str, name: str) -> dict[str, str]:
    return {"retriever": retriever, "collection_id": collection_id, "collection_name": name, "last_modified": ""}


LIVE = [_live("main", "c-live", "c-docs-v2"), _live("main", "private", "other-docs"), _live("archive", "c-old", "c-docs-v1")]


class ResolveTests(unittest.TestCase):
    def setUp(self) -> None:
        app_instance.set_instance_config(app_instance.parse_instance_config(CONFIG))

    def resolve(self, wp_id: str | None, reranker: RerankerConfig | None = None, **retrieval: object):
        return resolve(wp_id, RetrievalRequest(**retrieval), reranker, lambda: LIVE)

    def test_nothing_named_is_the_wps_default_collection(self) -> None:
        resolved = self.resolve("A")
        self.assertEqual((resolved.retriever, resolved.type, resolved.collection), ("main", "msearch", "docs-a"))
        self.assertEqual(self.resolve("B").collection, "docs-b")
        # An unknown WP is the default WP.
        self.assertEqual(self.resolve("nope").collection, "docs-a")

    def test_a_retriever_without_a_collection_takes_the_wps_first_one_on_it(self) -> None:
        self.assertEqual(self.resolve("A", retriever="archive").collection, "old-a")

    def test_a_named_collection_is_passed_on(self) -> None:
        for collection in ("old-a", "docs-b", "c-old"):
            with self.subTest(collection):
                resolved = self.resolve("A", retriever="archive", collection=collection)
                self.assertEqual((resolved.retriever, resolved.collection), ("archive", collection))

    def test_a_collection_no_wp_offers_is_refused(self) -> None:
        # Not listed, listed without a WP's prefix, and offered on another retriever.
        for collection in ("nope", "private", "docs-b", "c-old"):
            with self.subTest(collection), self.assertRaisesRegex(RetrievalRefused, f"Unknown collection '{collection}'"):
                self.resolve("C", retriever="main", collection=collection)

    def test_a_collection_without_a_retriever_goes_to_the_default_retriever(self) -> None:
        resolved = self.resolve("A", collection="c-live")
        self.assertEqual((resolved.retriever, resolved.collection), ("main", "c-live"))

    def test_a_one_corpus_retriever_has_no_collection(self) -> None:
        resolved = self.resolve("A", retriever="index", collection="ignored")
        self.assertEqual((resolved.retriever, resolved.type, resolved.collection), ("index", "local", None))

    def test_a_retriever_the_wp_does_not_offer_is_refused(self) -> None:
        with self.assertRaisesRegex(RetrievalRefused, "Local retrieval is available only for A. Use mSearch for B."):
            self.resolve("B", retriever="index")
        with self.assertRaisesRegex(RetrievalRefused, "available only for A, C"):
            self.resolve("B", retriever="main")

    def test_a_wp_with_a_prefix_may_search_every_retriever_that_lists_collections(self) -> None:
        self.assertEqual(self.resolve("C", retriever="main", collection="c-live").retriever, "main")

    def test_an_unknown_retriever_is_refused(self) -> None:
        with self.assertRaisesRegex(RetrievalRefused, "Unknown retriever 'elastic'"):
            self.resolve("A", retriever="elastic")

    def test_every_option_gets_the_retrievers_default(self) -> None:
        self.assertEqual(
            dict(self.resolve("A").options),
            {"min_relative_score": 0.5, "min_confidence": None, "rescore": False, "mode": "hybrid", "min_score": 0.2},
        )
        self.assertEqual(
            dict(self.resolve("A", retriever="index").options),
            {"min_relative_score": 0.3, "dense_weight": 0.7, "bm25_weight": 0.3, "min_score": 0.2},
        )

    def test_requested_options_are_checked(self) -> None:
        options = self.resolve("A", options={"rescore": True, "min_confidence": 0.4, "mode": "keyword"}).options
        self.assertEqual((options["rescore"], options["min_confidence"], options["mode"]), (True, 0.4, "keyword"))
        for bad in ({"dense_weight": 0.5}, {"min_score": 2}, {"rescore": "yes"}, {"mode": "fuzzy"}, {"min_score": None}):
            with self.subTest(bad), self.assertRaises(OptionError):
                self.resolve("A", options=bad)

    def test_top_k_defaults_to_the_instance_config(self) -> None:
        self.assertEqual(self.resolve("A").top_k, 7)
        self.assertEqual(self.resolve("A", top_k=0).top_k, 0)

    def test_rerank_follows_the_server_reranker(self) -> None:
        self.assertFalse(self.resolve("A", rerank={"enabled": True, "weight": 0.5}).rerank.active)
        reranker = RerankerConfig(model="m", weight=0.4, candidates=30)
        rerank = self.resolve("A", reranker).rerank
        self.assertEqual((rerank.active, rerank.weight, rerank.candidates), (True, 0.4, 30))
        self.assertFalse(self.resolve("A", reranker, rerank={"enabled": False}).rerank.active)

    def test_settings_describe_each_retrievers_options_with_its_defaults(self) -> None:
        described = {entry["id"]: entry for entry in retrievers_payload()}
        self.assertEqual(list(described), ["main", "archive", "index"])
        main_options = {option["name"]: option for option in described["main"]["options"]}
        self.assertEqual(main_options["min_relative_score"]["default"], 0.5)
        self.assertEqual(
            [option["name"] for option in described["main"]["options"] if option["shown"]],
            ["min_relative_score", "min_confidence", "rescore"],
        )
        self.assertIn("warning", main_options["rescore"])
        self.assertEqual(
            [option["name"] for option in described["index"]["options"] if option["shown"]], ["min_relative_score"]
        )
        self.assertTrue(described["main"]["discovers_collections"])
        self.assertFalse(described["index"]["discovers_collections"])


class EndpointResolutionTests(unittest.TestCase):
    """The resolution decides which of the app's retrievers a request reaches."""

    def setUp(self) -> None:
        app_instance.set_instance_config(app_instance.parse_instance_config(CONFIG))
        self.found = [Snippet(id="s", text="t", score=0.9)]
        self.main, self.archive, self.index = (FakeRetriever(list(self.found)) for _ in range(3))
        previous = deps.pipeline.retrievers
        deps.pipeline.retrievers = fake_retrievers(main=self.main, archive=self.archive, index=self.index)
        self.addCleanup(setattr, deps.pipeline, "retrievers", previous)

    def post(self, status: int = 200, **body: object):
        response = TestClient(main.app).post("/retrieve", json={"question": "q", **body})
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def test_retrieve_goes_to_the_named_retriever(self) -> None:
        self.post(wp_id="A", retrieval={"retriever": "archive", "collection": "old-a"})
        self.post(wp_id="A", retrieval={"retriever": "index"})
        self.post(wp_id="B")

        self.assertEqual(self.main.calls, [])
        self.assertEqual([call["collection"] for call in self.archive.calls], ["old-a", "docs-b"])
        self.assertEqual([call["collection"] for call in self.index.calls], [None])
        self.assertEqual(self.index.calls[0]["options"]["dense_weight"], 0.7)

    def test_a_retriever_the_wp_does_not_offer_is_a_400(self) -> None:
        detail = self.post(400, wp_id="B", retrieval={"retriever": "index"})["detail"]
        self.assertIn("Local retrieval is available only for A", detail)

    def test_a_collection_no_wp_offers_is_a_400_and_never_searched(self) -> None:
        self.main.collections = [
            {"collection_id": "c-live", "collection_name": "c-docs-v2", "last_modified": ""},
            {"collection_id": "private", "collection_name": "other-docs", "last_modified": ""},
        ]
        self.post(wp_id="C", retrieval={"retriever": "main", "collection": "c-live"})
        body = {"question": "q", "wp_id": "C", "retrieval": {"retriever": "main", "collection": "private"}}
        self.assertIn("Unknown collection 'private'", self.post(400, **body)["detail"])
        client = TestClient(main.app)
        llm = patch.object(deps, "resolve_llm_request", return_value=("test", "m", "k", "https://llm.test.invalid/v1"))
        llm.start()
        self.addCleanup(llm.stop)
        self.assertEqual(client.post("/chat", json=body).status_code, 400)
        for path in ("/retrieve/stream", "/chat/stream"):
            self.assertIn("Unknown collection 'private'", client.post(path, json=body).text)
        self.assertEqual([call["collection"] for call in self.main.calls], ["c-live"])

    def test_a_bad_option_is_a_422(self) -> None:
        detail = self.post(422, wp_id="A", retrieval={"retriever": "index", "options": {"rescore": True}})["detail"]
        self.assertIn("Unknown option(s) rescore", detail)

    def test_unknown_fields_of_the_retrieval_object_are_refused(self) -> None:
        self.post(422, retrieval={"msearch_collection": "x"})


if __name__ == "__main__":
    unittest.main()
