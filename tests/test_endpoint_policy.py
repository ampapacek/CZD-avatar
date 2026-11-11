import socket
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main
from app.api import deps


class PolicyErrorStatusTests(unittest.TestCase):
    """The msearch collection policy raises an HTTPException (400). The broad
    ``except Exception`` in /retrieve and /chat must not swallow it into a 500."""

    def setUp(self) -> None:
        self.client = TestClient(main.app, raise_server_exceptions=False)
        # A collection of the fixture's provider-restricted WP (allowed: "test").
        self.gated_collection = next(iter(deps.restricted_remote_collection_ids()))

    def test_retrieve_allows_gated_collection_regardless_of_provider(self) -> None:
        # Retrieve-only returns chunks to the browser and never sends them to an
        # LLM, so the provider restriction must not fire here.
        response = self.client.post(
            "/retrieve",
            json={
                "question": "Cokoliv?",
                "retrieval": {"collection": self.gated_collection},
            },
        )
        self.assertEqual(response.status_code, 200, response.text)

    def test_retrieve_rejects_local_backend_for_non_wp1(self) -> None:
        response = self.client.post(
            "/retrieve",
            json={
                "question": "Cokoliv?",
                "wp_id": "WP3-právo",
                "retrieval": {"retriever": "local"},
            },
        )
        self.assertEqual(response.status_code, 400, response.text)
        self.assertIn("Local retrieval", response.json()["detail"])

    def test_chat_policy_violation_returns_400_not_500(self) -> None:
        # A custom URL is resolved to check it is public; no network in tests.
        public = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.215.14", 443))]
        with patch("socket.getaddrinfo", return_value=public):
            response = self.client.post(
                "/chat",
                json={
                    "question": "Cokoliv?",
                    "retrieval": {"collection": self.gated_collection},
                    "llm_base_url": "https://example.com/api",
                },
            )
        self.assertEqual(response.status_code, 400, response.text)
        self.assertIn("Test provider", response.json()["detail"])

    def test_chat_rejects_local_backend_for_non_wp1(self) -> None:
        response = self.client.post(
            "/chat",
            json={
                "question": "Cokoliv?",
                "wp_id": "WP2-média",
                "retrieval": {"retriever": "local"},
            },
        )
        self.assertEqual(response.status_code, 400, response.text)
        self.assertIn("Local retrieval", response.json()["detail"])

    def test_settings_exposes_model_context_metadata(self) -> None:
        response = self.client.get("/settings")

        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        # Model metadata is per provider; there is no global map by model name.
        self.assertNotIn("model_context_windows", payload)
        self.assertNotIn("model_reasoning", payload)
        for provider in payload["llm_providers"]:
            self.assertIsInstance(provider.get("model_context_windows"), dict)
            self.assertIsInstance(provider.get("model_reasoning"), dict)
            self.assertIsInstance(provider.get("model_display_names"), dict)

    def test_settings_prefers_configured_collection_over_newest_live(self) -> None:
        deps.pipeline.retrievers.get("msearch").collections = [
            {
                "collection_id": "older-id",
                "collection_name": "wp1-histoedu-2025-10-22",
                "last_modified": "2025-10-22",
            },
            {
                "collection_id": "newest-id",
                "collection_name": "wp1-histoedu-2026-06-01",
                "last_modified": "2026-06-01",
            },
            {
                "collection_id": "configured-id",
                "collection_name": "wp1-histoedu-v2026-02",
                "last_modified": "2026-02-01",
            },
        ]

        response = self.client.get("/settings")

        self.assertEqual(response.status_code, 200, response.text)
        wp1 = next(wp for wp in response.json()["wps"] if wp["id"] == "WP1-historie")
        self.assertEqual(wp1["default_collection_id"], "configured-id")

    def test_settings_collections_name_their_retriever_and_keep_the_other_retrievers_ones(self) -> None:
        deps.pipeline.retrievers.get("msearch").collections = [
            {"collection_id": "live-id", "collection_name": "wp1-histoedu-2026-06-01", "last_modified": "2026-06-01"},
        ]

        wps = {wp["id"]: wp for wp in self.client.get("/settings").json()["wps"]}

        # The live list replaces the configured mSearch collection; the local one stays.
        self.assertEqual(
            wps["WP1-historie"]["collections"],
            [
                {"id": "live-id", "label": "wp1-histoedu-2026-06-01", "retriever": "msearch", "collection": "live-id"},
                {"id": "wp1-local", "label": "Místní index", "retriever": "local", "collection": None},
            ],
        )
        self.assertEqual(wps["WP1-historie"]["default_collection_id"], "live-id")
        # Without a live list: the configured ones.
        self.assertEqual(wps["WP2-média"]["collections"][0]["retriever"], "msearch")
        self.assertTrue(wps["WP2-média"]["collections"][0]["collection"])


class IngestEndpointTests(unittest.TestCase):
    def test_ingest_is_not_served(self) -> None:
        # Indexing runs only from scripts/ingest.py on the server.
        response = TestClient(main.app).post("/ingest", json={"reset": True})
        self.assertIn(response.status_code, (404, 405))


if __name__ == "__main__":
    unittest.main()
