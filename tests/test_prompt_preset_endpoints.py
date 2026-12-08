import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main
from app.api import deps
from app.api import prompt_presets as prompt_presets_api
from app.api import query_transform as query_transform_api
from app.api import settings as settings_api


class PromptPresetEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.path = Path(self._tmp.name) / "prompt_presets.json"
        self._orig_path = deps.settings.prompt_presets_path
        self._orig_password = deps.settings.admin_password
        deps.settings.prompt_presets_path = self.path
        deps.settings.admin_password = "s3cret"
        self.client = TestClient(main.app)

    def tearDown(self) -> None:
        deps.settings.prompt_presets_path = self._orig_path
        deps.settings.admin_password = self._orig_password
        self._tmp.cleanup()

    def _create(self, name: str, owner_id: str | None) -> dict:
        response = self.client.post(
            "/prompt-presets",
            json={
                "name": name,
                "system_prompt": "sys",
                "user_prompt_template": "{question}",
                "owner_id": owner_id,
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_errors_are_in_czech(self) -> None:
        blank = self.client.post("/prompt-presets", json={"name": " ", "system_prompt": "s", "user_prompt_template": "u"})
        self.assertEqual((blank.status_code, blank.json()["detail"]), (400, "Zadej název profilu."))
        missing = self.client.delete("/prompt-presets/no-such-preset", params={"owner_id": "o"})
        self.assertEqual((missing.status_code, missing.json()["detail"]), (404, "Profil nebyl nalezen."))

    def test_oversized_preset_and_owner_id_are_refused(self) -> None:
        payload = {"name": "big", "system_prompt": "sys", "user_prompt_template": "{question}", "note": "x" * 300_000}
        self.assertEqual(self.client.post("/prompt-presets", json=payload).status_code, 413)
        payload = {"name": "small", "system_prompt": "sys", "user_prompt_template": "{question}", "owner_id": "x" * 5000}
        self.assertEqual(self.client.post("/prompt-presets", json=payload).status_code, 422)

    def test_oversized_prompt_fields_are_refused_with_a_422(self) -> None:
        from app.models import PROMPT_MAX_LENGTH

        for field in ("system_prompt", "user_prompt_template"):
            body = {"name": "Big", "system_prompt": "s", "user_prompt_template": "u", "owner_id": "o"}
            body[field] = "x" * (PROMPT_MAX_LENGTH + 1)
            response = self.client.post("/prompt-presets", json=body)
            self.assertEqual(response.status_code, 422, field)
        body = {"name": "Max", "system_prompt": "x" * PROMPT_MAX_LENGTH, "user_prompt_template": "u", "owner_id": "o"}
        self.assertEqual(self.client.post("/prompt-presets", json=body).status_code, 200)

    def test_owner_id_is_never_returned(self) -> None:
        created = self._create("Mine", owner_id="owner-a")
        self.assertTrue(created["mine"])
        for owner, expect_mine in (("", False), ("owner-b", False), ("owner-a", True)):
            listed = self.client.get("/prompt-presets", params={"owner_id": owner}).json()
            self.assertNotIn("owner_id", listed[0])
            self.assertEqual(listed[0]["mine"], expect_mine)

    def test_owner_updates_and_deletes_without_password(self) -> None:
        created = self._create("Mine", owner_id="owner-a")
        update = self.client.post(
            "/prompt-presets",
            json={
                "id": created["id"],
                "name": "Mine v2",
                "note": "Updated usage experience.",
                "system_prompt": "sys",
                "user_prompt_template": "{question}",
                "owner_id": "owner-a",
            },
        )
        self.assertEqual(update.status_code, 200, update.text)
        self.assertEqual(update.json()["name"], "Mine v2")
        self.assertEqual(update.json()["note"], "Updated usage experience.")
        self.assertEqual(update.json()["id"], created["id"])

        deleted = self.client.delete(f"/prompt-presets/{created['id']}", params={"owner_id": "owner-a"})
        self.assertEqual(deleted.status_code, 204)

    def test_other_browser_blocked_without_password(self) -> None:
        created = self._create("Shared", owner_id="owner-a")
        update = self.client.post(
            "/prompt-presets",
            json={
                "id": created["id"],
                "name": "Hijacked",
                "system_prompt": "sys",
                "user_prompt_template": "{question}",
                "owner_id": "owner-b",
            },
        )
        self.assertEqual(update.status_code, 403)
        deleted = self.client.delete(f"/prompt-presets/{created['id']}", params={"owner_id": "owner-b"})
        self.assertEqual(deleted.status_code, 403)

    def test_other_browser_allowed_with_password(self) -> None:
        created = self._create("Shared", owner_id="owner-a")
        update = self.client.post(
            "/prompt-presets",
            json={
                "id": created["id"],
                "name": "Edited by admin",
                "system_prompt": "sys",
                "user_prompt_template": "{question}",
                "owner_id": "owner-b",
                "admin_password": "s3cret",
            },
        )
        self.assertEqual(update.status_code, 200, update.text)
        deleted = self.client.delete(
            f"/prompt-presets/{created['id']}",
            params={"owner_id": "owner-b"},
            headers={"X-Admin-Password": "s3cret"},
        )
        self.assertEqual(deleted.status_code, 204)

    def test_saved_server_prompt_writes_only_intended_fields(self) -> None:
        response = self.client.post(
            "/prompt-presets",
            json={
                "name": "Scoped",
                "wp_id": "WP2-média",
                "note": "Why this variant exists.",
                "system_prompt": "sys",
                "user_prompt_template": "{question}",
                "owner_id": "owner-a",
                # Legacy field a stale client might still send; must not be persisted.
                "style_prompts": {"ucitel": "x"},
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["wp_id"], "WP2-média")

        written = json.loads(self.path.read_text(encoding="utf-8"))["presets"][0]
        self.assertEqual(
            set(written),
            {
                "id",
                "name",
                "wp_id",
                "note",
                "system_prompt",
                "user_prompt_template",
                "placeholders",
                "query_transform",
                "owner_id",
                "updated_at",
            },
        )
        self.assertEqual(response.json()["note"], "Why this variant exists.")

    def test_write_failure_returns_structured_json_error(self) -> None:
        with patch.object(
            prompt_presets_api,
            "save_prompt_preset",
            side_effect=PermissionError("permission denied"),
        ):
            response = self.client.post(
                "/prompt-presets",
                json={
                    "name": "Cannot save",
                    "system_prompt": "sys",
                    "user_prompt_template": "{question}",
                    "owner_id": "owner-a",
                },
            )

        self.assertEqual(response.status_code, 500)
        self.assertEqual(
            response.json(),
            {"detail": "Sdílený prompt se nepodařilo uložit na server."},
        )

    def test_ownerless_preset_requires_password(self) -> None:
        created = self._create("Legacy", owner_id="")
        update = self.client.post(
            "/prompt-presets",
            json={
                "id": created["id"],
                "name": "Legacy edited",
                "system_prompt": "sys",
                "user_prompt_template": "{question}",
                "owner_id": "owner-x",
            },
        )
        self.assertEqual(update.status_code, 403)
        deleted = self.client.delete(f"/prompt-presets/{created['id']}", params={"owner_id": "owner-x"})
        self.assertEqual(deleted.status_code, 403)

    def _save_laik(self, system_prompt: str, owner_id: str, admin_password: str | None = None):
        return self.client.post(
            "/prompt-presets",
            json={
                "id": "wp1-laik",
                "name": "Laik",
                "wp_id": "WP1-historie",
                "system_prompt": system_prompt,
                "user_prompt_template": "{question}",
                "owner_id": owner_id,
                "admin_password": admin_password,
            },
        )

    def test_only_an_admin_saves_a_preset_under_a_builtin_id(self) -> None:
        # A preset under a built-in id replaces the built-in for everybody, so a
        # non-admin is refused even when they own the existing copy.
        refused = self._save_laik("user override", owner_id="owner-a")
        self.assertEqual(refused.status_code, 400)
        self.assertFalse(self.path.exists())

        created = self._save_laik("admin override", owner_id="owner-a", admin_password="s3cret")
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(created.json()["id"], "wp1-laik")

        owner_update = self._save_laik("owner update", owner_id="owner-a")
        self.assertEqual(owner_update.status_code, 400)

        admin_update = self._save_laik("admin update", owner_id="owner-b", admin_password="s3cret")
        self.assertEqual(admin_update.status_code, 200, admin_update.text)
        self.assertEqual(admin_update.json()["system_prompt"], "admin update")

    def test_new_preset_named_like_a_builtin_gets_another_id(self) -> None:
        created = self._create("wp1 laik", owner_id="owner-a")
        self.assertEqual(created["id"], "wp1-laik-2")

    def test_preset_id_must_be_a_short_slug(self) -> None:
        for bad_id in ("Laik", "laik ws", "../x", "x" * 65, ""):
            response = self.client.post(
                "/prompt-presets",
                json={
                    "id": bad_id,
                    "name": "Laik",
                    "system_prompt": "sys",
                    "user_prompt_template": "{question}",
                    "owner_id": "owner-a",
                },
            )
            self.assertEqual(response.status_code, 400, bad_id)

    def test_long_name_gets_an_id_that_can_be_updated(self) -> None:
        first = self._create("Velmi " * 20, owner_id="owner-a")
        second = self._create("Velmi " * 20, owner_id="owner-a")
        self.assertLessEqual(len(first["id"]), 64)
        self.assertLessEqual(len(second["id"]), 64)
        self.assertNotEqual(first["id"], second["id"])
        update = self.client.post(
            "/prompt-presets",
            json={
                "id": second["id"],
                "name": "Kratší",
                "system_prompt": "sys",
                "user_prompt_template": "{question}",
                "owner_id": "owner-a",
            },
        )
        self.assertEqual(update.status_code, 200, update.text)
        self.assertEqual(update.json()["id"], second["id"])

    def test_admin_saves_transformation_only_override_for_builtin_prompt(self) -> None:
        saved_prompt = self._create("Unrelated", owner_id="owner-a")
        response = self.client.put(
            "/prompt-presets/builtin-overrides/wp1-ucitel",
            json={
                "admin_password": "s3cret",
                "query_transform": {
                    "enabled": True,
                    "auto_apply": True,
                    "default_action": "translate",
                    "actions": [
                        {
                            "id": "translate",
                            "label": "Translate",
                            "description": "Translate the query.",
                            "type": "llm",
                            "prompt_template": "Translate: {question}",
                        }
                    ],
                },
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["prompt_id"], "wp1-ucitel")
        document = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(document["presets"][0]["id"], saved_prompt["id"])
        override = document["builtin_overrides"]["wp1-ucitel"]
        self.assertEqual(set(override), {"query_transform"})
        self.assertNotIn("system_prompt", override)

        wps = settings_api._wps_payload_with_live_collections()
        builtin = next(
            prompt
            for wp in wps
            for prompt in wp["builtin_prompts"]
            if prompt["id"] == "wp1-ucitel"
        )
        self.assertTrue(builtin["system_prompt"])
        self.assertTrue(builtin["query_transform"]["enabled"])
        self.assertEqual(query_transform_api._effective_query_transform("wp1-ucitel")["default_action"], "translate")

    def test_builtin_override_requires_admin_password(self) -> None:
        response = self.client.put(
            "/prompt-presets/builtin-overrides/wp1-ucitel",
            json={
                "query_transform": {
                    "enabled": False,
                    "actions": [],
                },
            },
        )

        self.assertEqual(response.status_code, 403)
        self.assertFalse(self.path.exists())

    def test_builtin_override_rejects_unknown_prompt(self) -> None:
        response = self.client.put(
            "/prompt-presets/builtin-overrides/not-a-prompt",
            json={
                "admin_password": "s3cret",
                "query_transform": {
                    "enabled": False,
                    "actions": [],
                },
            },
        )

        self.assertEqual(response.status_code, 404)

    def test_admin_can_remove_builtin_override_without_removing_presets(self) -> None:
        saved_prompt = self._create("Unrelated", owner_id="owner-a")
        created = self.client.put(
            "/prompt-presets/builtin-overrides/wp1-ucitel",
            json={
                "admin_password": "s3cret",
                "query_transform": {
                    "enabled": False,
                    "actions": [],
                },
            },
        )
        self.assertEqual(created.status_code, 200, created.text)

        deleted = self.client.delete(
            "/prompt-presets/builtin-overrides/wp1-ucitel",
            headers={"X-Admin-Password": "s3cret"},
        )

        self.assertEqual(deleted.status_code, 204)
        document = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(document["builtin_overrides"], {})
        self.assertEqual(document["presets"][0]["id"], saved_prompt["id"])


if __name__ == "__main__":
    unittest.main()
