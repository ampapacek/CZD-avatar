import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main
from app.models import ChatRequest
from fastapi import HTTPException
from app.api import deps
from app.api import settings as settings_api
from app.admin_password_guard import AdminPasswordGuard


class AdminPasswordGuardTests(unittest.TestCase):
    def test_locks_after_distinct_wrong_guesses_and_unlocks_later(self) -> None:
        guard = AdminPasswordGuard(max_failures=3, window_seconds=60, lockout_seconds=100)
        for index in range(3):
            self.assertEqual(guard.retry_after(now=index), 0)
            guard.failed(f"guess {index}", now=index)
        self.assertEqual(guard.retry_after(now=3), 99)
        self.assertEqual(guard.retry_after(now=102), 0)

    def test_repeating_one_wrong_value_counts_once(self) -> None:
        # A stale password stored in a browser is sent with every request.
        guard = AdminPasswordGuard(max_failures=3)
        for index in range(10):
            guard.failed("stale", now=index)
        self.assertEqual(guard.retry_after(now=10), 0)

    def test_old_failures_leave_the_window(self) -> None:
        guard = AdminPasswordGuard(max_failures=3, window_seconds=60)
        guard.failed("a", now=0)
        guard.failed("b", now=1)
        guard.failed("c", now=100)
        self.assertEqual(guard.retry_after(now=100), 0)

    def test_check_compares_and_counts_in_one_step(self) -> None:
        guard = AdminPasswordGuard(max_failures=2, lockout_seconds=100)
        self.assertEqual(guard.check("s3cret", "s3cret", now=0), (True, 0.0))
        self.assertEqual(guard.check("a", "s3cret", now=1), (False, 0.0))
        self.assertEqual(guard.check("b", "s3cret", now=2), (False, 0.0))
        self.assertEqual(guard.check("s3cret", "s3cret", now=3), (False, 99))


class SharedPasswordEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        self.patches = [
            patch.object(deps.settings, "admin_password", "s3cret"),
            patch.object(deps, "admin_password_guard", AdminPasswordGuard(max_failures=3)),
        ]
        for item in self.patches:
            item.start()
        self.client = TestClient(main.app)

    def tearDown(self) -> None:
        for item in reversed(self.patches):
            item.stop()

    def unlock(self, password: str):
        return self.client.post("/unlock", json={"password": password})

    def test_unlock_is_blocked_after_wrong_guesses_even_for_the_right_password(self) -> None:
        self.assertTrue(self.unlock("s3cret").json()["unlocked"])
        for index in range(3):
            self.assertFalse(self.unlock(f"guess {index}").json()["unlocked"])
        response = self.unlock("s3cret")
        self.assertEqual(response.status_code, 429)
        self.assertIn("zablokované", response.json()["detail"])

    def test_other_admin_password_endpoints_share_the_limit(self) -> None:
        for index in range(3):
            self.client.delete("/prompt-presets/builtin-overrides/x", headers={"X-Admin-Password": f"guess {index}"})
        response = self.client.delete("/prompt-presets/builtin-overrides/x", headers={"X-Admin-Password": "s3cret"})
        self.assertEqual(response.status_code, 429)

    def test_password_in_the_url_is_refused(self) -> None:
        # A URL ends up in access and proxy logs; the password goes in X-Admin-Password.
        for url in (
            "/prompt-presets/builtin-overrides/wp1-laik",
            "/prompt-presets/some-preset",
            "/placeholders/length",
            "/shared-history/some-item",
        ):
            response = self.client.delete(url, params={"owner_id": "o", "admin_password": "s3cret"})
            self.assertEqual(response.status_code, 400, url)
            self.assertIn("X-Admin-Password", response.json()["detail"])

    def test_blocked_password_does_not_break_public_models(self) -> None:
        for index in range(3):
            self.unlock(f"guess {index}")
        # A browser still sending the saved (right) password asks for a public model.
        public = ChatRequest(question="x", model="test-model", admin_password="s3cret")
        self.assertEqual(deps.resolve_llm_request(public)[1], "test-model")
        locked = ChatRequest(question="x", model="locked-model", admin_password="s3cret")
        with self.assertRaises(HTTPException) as caught:
            deps.resolve_llm_request(locked)
        self.assertEqual(caught.exception.status_code, 429)

    def test_stale_password_with_public_model_is_not_a_guess(self) -> None:
        for index in range(5):
            deps.resolve_llm_request(ChatRequest(question="x", model="test-model", admin_password=f"old {index}"))
        self.assertTrue(self.unlock("s3cret").json()["unlocked"])

    def test_missing_password_is_not_a_guess(self) -> None:
        for _ in range(5):
            self.unlock("")
        self.assertTrue(self.unlock("s3cret").json()["unlocked"])


class LockedModelTests(unittest.TestCase):
    """The test provider has a server key; only `test-model` is public."""

    def setUp(self) -> None:
        self.patch = patch.object(deps.settings, "admin_password", "s3cret")
        self.patch.start()

    def tearDown(self) -> None:
        self.patch.stop()

    def resolve(self, **fields):
        return deps.resolve_llm_request(ChatRequest(question="x", **fields))

    def test_server_key_does_not_unlock_other_models(self) -> None:
        with self.assertRaises(HTTPException) as caught:
            self.resolve(model="expensive-model")
        self.assertEqual(caught.exception.status_code, 400)
        self.assertEqual(self.resolve(model="test-model")[2], "test-key")

    def test_password_or_own_key_unlocks(self) -> None:
        self.assertEqual(self.resolve(model="expensive-model", admin_password="s3cret")[1], "expensive-model")
        with patch("app.chat.request.validate_api_key"):
            resolved = self.resolve(model="expensive-model", llm_api_key="own-key")
        self.assertEqual(resolved[2], "own-key")


class ProviderRefreshCooldownTests(unittest.TestCase):
    def test_forced_refresh_runs_at_most_once_per_cooldown(self) -> None:
        calls = []
        original = deps.refresh_provider_state

        def record(force_model_refresh: bool = False) -> None:
            calls.append(force_model_refresh)
            original()

        with (
            patch.object(settings_api, "_last_forced_provider_refresh", float("-inf")),
            patch.object(deps, "refresh_provider_state", record),
        ):
            client = TestClient(main.app)
            for _ in range(3):
                self.assertEqual(client.post("/llm-providers/refresh").status_code, 200)
            self.assertEqual(calls, [True, False, False])
            # The live collection list is re-fetched with the models, and as rarely.
            self.assertEqual(deps.pipeline.retrievers.get("msearch").collection_refreshes, [True, False, False])
