"""Which configured retriever the old request fields go to (decision D3 of step 1b-i)."""

import unittest

from fastapi.testclient import TestClient

from app import instance as app_instance
from app import main
from app.chat.answer_cache import chat_key_input
from app.models import ChatRequest
from app.retrieval.base import Snippet
from app.retrieval.legacy import Resolution, RetrievalRefused, resolve
from tests.fake_retriever import FakeRetriever, fake_retrievers


def _msearch(retriever_id: str) -> dict:
    return {"id": retriever_id, "type": "msearch", "base_url": "https://m.test", "username_env": "U", "password_env": "P"}


def _prompts(wp_id: str) -> list[dict]:
    return [{"id": f"{wp_id}-p", "name": "P", "system_prompt": "S", "user_prompt_template": "{question}"}]


CONFIG = {
    "retrievers": [
        _msearch("main"),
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
    ],
}


class ResolveTests(unittest.TestCase):
    def setUp(self) -> None:
        app_instance.set_instance_config(app_instance.parse_instance_config(CONFIG))
        self.archive = FakeRetriever(collections=[{"collection_id": "live-old", "collection_name": "a-x", "last_modified": ""}])
        self.retrievers = fake_retrievers(main=FakeRetriever(), archive=self.archive, index=FakeRetriever())

    def resolve(self, wp_id: str | None, backend: str | None, collection: str | None) -> Resolution:
        return resolve(wp_id, backend, collection, self.retrievers)

    def test_1_another_type_goes_to_the_wps_first_collection_of_that_type(self) -> None:
        self.assertEqual(self.resolve("A", "local", "docs-a"), Resolution("index", "local", None))

    def test_1_another_type_the_wp_does_not_offer_is_refused(self) -> None:
        with self.assertRaisesRegex(RetrievalRefused, "Local retrieval is available only for A. Use mSearch for B."):
            self.resolve("B", "local", None)

    def test_1_the_default_type_is_not_a_choice_of_retriever(self) -> None:
        self.assertEqual(self.resolve("A", "msearch", None), Resolution("main", "msearch", "docs-a"))

    def test_2_a_configured_remote_id_picks_its_collections_retriever(self) -> None:
        self.assertEqual(self.resolve("A", "msearch", "old-a"), Resolution("archive", "msearch", "old-a"))
        # Another WP's collection too (the provider policy checks it separately).
        self.assertEqual(self.resolve("A", None, "docs-b"), Resolution("archive", "msearch", "docs-b"))

    def test_3_a_live_collection_goes_to_the_retriever_that_listed_it(self) -> None:
        self.assertEqual(self.resolve("A", None, "live-old"), Resolution("archive", "msearch", "live-old"))

    def test_4_an_unknown_id_goes_to_the_default_retriever_unchanged(self) -> None:
        self.assertEqual(self.resolve("A", "msearch", "nobody-knows"), Resolution("main", "msearch", "nobody-knows"))

    def test_5_no_collection_is_the_wps_default_collection(self) -> None:
        self.assertEqual(self.resolve("A", None, None), Resolution("main", "msearch", "docs-a"))
        self.assertEqual(self.resolve("B", "", "  "), Resolution("archive", "msearch", "docs-b"))
        # An unknown WP is the default WP.
        self.assertEqual(self.resolve("nope", None, None), Resolution("main", "msearch", "docs-a"))

    def test_an_unknown_type_is_passed_on_to_fail_at_retrieval(self) -> None:
        self.assertEqual(self.resolve("A", "elastic", "x"), Resolution("elastic", "elastic", "x"))

    def test_without_a_second_lister_no_collections_are_listed(self) -> None:
        app_instance.set_instance_config(
            app_instance.parse_instance_config({**CONFIG, "wps": [{**CONFIG["wps"][1], "id": "B"}]})
        )
        retrievers = fake_retrievers(archive=self.archive)

        self.assertEqual(resolve("B", None, "live-old", retrievers), Resolution("archive", "msearch", "live-old"))
        self.assertEqual(self.archive.collection_refreshes, [])


class EndpointResolutionTests(unittest.TestCase):
    """The resolution decides which of the app's retrievers a request reaches."""

    def setUp(self) -> None:
        app_instance.set_instance_config(app_instance.parse_instance_config(CONFIG))
        self.found = [Snippet(id="s", text="t", score=0.9)]
        self.main, self.archive, self.index = (FakeRetriever(list(self.found)) for _ in range(3))
        previous = main.pipeline.retrievers
        main.pipeline.retrievers = fake_retrievers(main=self.main, archive=self.archive, index=self.index)
        self.addCleanup(setattr, main.pipeline, "retrievers", previous)

    def post(self, **body: object) -> dict:
        response = TestClient(main.app).post("/retrieve", json={"question": "q", **body})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_retrieve_goes_to_the_resolved_retriever(self) -> None:
        self.post(wp_id="A", msearch_collection="old-a")
        self.post(wp_id="A", retrieval_backend="local")
        self.post(wp_id="B")

        self.assertEqual(self.main.calls, [])
        self.assertEqual([call["collection"] for call in self.archive.calls], ["old-a", "docs-b"])
        self.assertEqual([call["collection"] for call in self.index.calls], [None])

    def test_a_type_the_wp_does_not_offer_is_a_400(self) -> None:
        response = TestClient(main.app).post("/retrieve", json={"question": "q", "wp_id": "B", "retrieval_backend": "local"})

        self.assertEqual(response.status_code, 400)
        self.assertIn("Local retrieval is available only for A", response.json()["detail"])


class RefusedRequestKeyTests(unittest.TestCase):
    """The answer-cache key is made before the policy refuses a request, so a
    refused one must still get a key, not an error."""

    def key_input(self, **body: object) -> dict:
        request = ChatRequest(question="q", **body)
        return chat_key_input(
            request, {}, {}, "medium", "test", "test-model", None,
            settings=main.settings, retrieval_enabled=True,
            retrievers=main.pipeline.retrievers, reranker=None,
        )

    def test_a_type_another_wp_offers(self) -> None:
        app_instance.set_instance_config(app_instance.parse_instance_config(CONFIG))

        self.assertEqual(self.key_input(wp_id="B", retrieval_backend="local")["retrieval_backend"], "local")

    def test_a_type_no_retriever_has(self) -> None:
        msearch_only = {**CONFIG, "retrievers": CONFIG["retrievers"][:2], "wps": [CONFIG["wps"][1]]}
        app_instance.set_instance_config(app_instance.parse_instance_config(msearch_only))

        self.assertEqual(self.key_input(retrieval_backend="local")["retrieval_backend"], "local")
        response = TestClient(main.app).post("/retrieve", json={"question": "q", "retrieval_backend": "local"})
        self.assertEqual(response.status_code, 400)
        self.assertIn("Local retrieval is not enabled for any WP", response.json()["detail"])


if __name__ == "__main__":
    unittest.main()
