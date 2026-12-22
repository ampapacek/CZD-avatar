"""Cached query transforms: the same question gets the same search query, so a
profile that transforms the query automatically can be served from the answer
cache, and warming fills both."""

import unittest
from unittest.mock import patch

from app.api import answer_cache as answer_cache_api
from app.api import deps
from app.chat.cache_warming import (
    Job,
    auto_transform_action,
    request_body,
    transform_body,
    transform_needed,
    warm,
)
from tests.test_answer_cache_admin import ADMIN
from tests.test_warm_cache import QUESTION, WarmTestCase, browser_body

LLM_ACTION = {
    "id": "llm-translate",
    "label": "LLM",
    "description": "Translate the question into an English search query.",
    "type": "llm",
    "prompt_template": "Translate into English: {question}\n{instruction}",
    "use_transformed_for_answer": False,
}
TRANSFORM = {"enabled": True, "auto_apply": True, "default_action": "llm-translate", "actions": [LLM_ACTION]}


class AutoTransformActionTests(unittest.TestCase):
    def test_follows_the_browser(self) -> None:
        other = {**LLM_ACTION, "id": "other"}
        self.assertEqual(auto_transform_action({"query_transform": TRANSFORM}), LLM_ACTION)
        self.assertIsNone(auto_transform_action({}))
        self.assertIsNone(auto_transform_action({"query_transform": {**TRANSFORM, "enabled": False}}))
        self.assertIsNone(auto_transform_action({"query_transform": {**TRANSFORM, "auto_apply": False}}))
        # An unknown default falls back to the first action, as in query-transform.js.
        config = {**TRANSFORM, "default_action": "missing", "actions": [other, LLM_ACTION]}
        self.assertEqual(auto_transform_action({"query_transform": config}), other)


class TransformNeededTests(unittest.TestCase):
    def test_a_search_only_transform_needs_retrieval(self) -> None:
        with_sources = {"use_sources": True, "retrieval": {"top_k": 10}}
        answer_action = {**LLM_ACTION, "use_transformed_for_answer": True}
        self.assertTrue(transform_needed(with_sources, LLM_ACTION))
        for body in ({"use_sources": False, "retrieval": {"top_k": 10}}, {"use_sources": True, "retrieval": {"top_k": 0}}):
            with self.subTest(body=body):
                self.assertFalse(transform_needed(body, LLM_ACTION))
                self.assertTrue(transform_needed(body, answer_action))


class TransformCacheTestCase(WarmTestCase):
    def setUp(self) -> None:
        overrides = {}
        for item in (
            patch("app.api.query_transform.load_builtin_prompt_overrides", lambda _path: overrides),
            patch("app.api.settings.load_builtin_prompt_overrides", lambda _path: overrides),
            patch.object(deps.settings, "admin_password", "secret"),
            patch.object(answer_cache_api, "_warm_run", None),
        ):
            item.start()
            self.addCleanup(item.stop)
        super().setUp()
        wp = self.app_settings["wps"][0]
        overrides[wp["default_prompt_id"]] = {"query_transform": TRANSFORM}
        self.app_settings = self.client.get("/settings").json()
        self.wp = self.app_settings["wps"][0]
        self.profile = next(p for p in self.wp["builtin_prompts"] if p["id"] == self.wp["default_prompt_id"])
        self.llm.utility_answer = "first query"

    def browser_transform(self, question=QUESTION, **extra):
        """What executeQueryTransformRow in query-transform.js sends."""

        response = self.client.post(
            "/query-transform",
            json={
                "question": question,
                "wp_id": self.wp["id"],
                "prompt_preset_id": self.profile["id"],
                "action_id": LLM_ACTION["id"],
                "action": LLM_ACTION,
                "instruction": "",
                "model": self.provider["default_model"],
                "llm_provider": self.provider["id"],
                "llm_base_url": self.provider["base_url"],
                "llm_api_key": None,
                "admin_password": None,
                **extra,
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def browser_answer(self, transformed):
        """The browser's first turn after the automatic transform."""

        body = {
            **browser_body(self.app_settings, self.wp, self.profile, self.provider, QUESTION),
            "retrieval_query": transformed,
            "use_retrieval_query_for_answer": False,
            "query_transform_ms": 321,
            "query_transform_kind": "llm",
        }
        return self.ask(**body)

    def no_sources_answer(self, **extra):
        body = {**browser_body(self.app_settings, self.wp, self.profile, self.provider, QUESTION),
                "use_sources": False, **extra}
        return next(data for name, data in self.ask(**body) if name == "sources")

    def warm_dialog(self, **body):
        response = self.client.post(
            "/answer-cache/warm", json={"wp": [self.wp["id"]], "questions": [QUESTION], **body}, headers=ADMIN
        )
        self.assertEqual(response.status_code, 200, response.text)
        if body.get("dry_run"):
            return response.json()
        answer_cache_api._warm_run.join(10)
        return self.client.get("/answer-cache/warm", headers=ADMIN).json()

    def transform_calls(self):
        return [call for call in self.llm.calls if not call["streamed"]]

    def transform_pinned(self, key):
        with self.cache._connect() as conn:
            return conn.execute("SELECT pinned FROM query_transforms WHERE key = ?", (key,)).fetchone()["pinned"]


class EndpointTests(TransformCacheTestCase):
    def test_the_same_question_gets_the_same_query(self) -> None:
        first = self.browser_transform()
        self.assertEqual((first["transformed_query"], first["cache_hit"]), ("first query", False))
        self.assertTrue(first["cache_key"])
        self.llm.utility_answer = "another query"
        second = self.browser_transform()
        self.assertEqual((second["transformed_query"], second["cache_hit"], second["cache_key"]),
                         ("first query", True, first["cache_key"]))
        self.assertEqual(len(self.transform_calls()), 1)

        # Another question, instruction or model is another transform.
        self.assertFalse(self.browser_transform("Kdo byl Žižka?")["cache_hit"])
        self.assertFalse(self.browser_transform(instruction="Use synonyms.")["cache_hit"])
        with patch.object(deps, "resolve_llm_request", return_value=("test", "other-model", "k", "https://llm.test.invalid/v1")):
            self.assertFalse(self.browser_transform()["cache_hit"])
        self.assertEqual(len(self.transform_calls()), 4)

    def test_nothing_cached_with_the_cache_off(self) -> None:
        with patch.object(deps, "get_answer_cache", lambda: None):
            result = self.browser_transform()
            self.assertEqual((result["cache_key"], result["cache_hit"]), (None, False))
            self.browser_transform()
        self.assertEqual(len(self.transform_calls()), 2)

    def test_nothing_stored_for_a_user_who_stores_no_history(self) -> None:
        self.browser_transform()
        with patch("app.api.query_transform.history_storage_off", return_value=True):
            self.assertTrue(self.browser_transform()["cache_hit"])
            self.assertFalse(self.browser_transform("Kdo byl Žižka?")["cache_hit"])
        self.assertFalse(self.browser_transform("Kdo byl Žižka?")["cache_hit"])


class NoSourcesTests(TransformCacheTestCase):
    def test_warming_without_sources_skips_a_search_only_transform(self) -> None:
        status = self.warm_dialog(collection="__no_sources__")
        self.assertEqual((status["generated"], status["failed"]), (1, 0), status)
        self.assertEqual(self.transform_calls(), [])
        # The browser skips the transform too; with or without its query the
        # request finds the warmed entry.
        self.assertTrue(self.no_sources_answer()["cache_hit"])
        self.assertTrue(self.no_sources_answer(retrieval_query="first query", query_transform_kind="llm")["cache_hit"])

    def test_an_unused_search_query_shares_the_entry(self) -> None:
        plain = self.no_sources_answer()
        self.assertFalse(plain["cache_hit"])
        # A profile with an automatic transform: the query goes nowhere.
        transformed = self.no_sources_answer(retrieval_query="first query", query_transform_kind="llm")
        self.assertTrue(transformed["cache_hit"])
        self.assertEqual(transformed["cache_key"], plain["cache_key"])
        # A transformed query the answer is built from is another answer.
        used = self.no_sources_answer(retrieval_query="first query", use_retrieval_query_for_answer=True)
        self.assertFalse(used["cache_hit"])


class WarmingTests(TransformCacheTestCase):
    def test_jobs_carry_the_browser_transform(self) -> None:
        body = request_body(self.app_settings, self.wp, self.profile, self.provider, "", QUESTION, None)
        self.assertEqual(
            transform_body(body, auto_transform_action(self.profile)),
            {"question": QUESTION, "wp_id": self.wp["id"], "prompt_preset_id": self.profile["id"],
             "action_id": "llm-translate", "action": LLM_ACTION, "instruction": "",
             "model": body["model"], "llm_provider": self.provider["id"], "admin_password": None},
        )

    def test_dialog_warming_fills_what_the_browser_hits(self) -> None:
        status = self.warm_dialog()
        self.assertEqual((status["generated"], status["failed"]), (1, 0), status)
        self.assertEqual(len(self.transform_calls()), 1)

        # A visitor: the transform comes from the cache, and so does the answer.
        self.llm.utility_answer = "another query"
        transform = self.browser_transform()
        self.assertEqual((transform["transformed_query"], transform["cache_hit"]), ("first query", True))
        self.assertEqual(self.transform_pinned(transform["cache_key"]), 1)
        sources = next(data for name, data in self.browser_answer(transform["transformed_query"]) if name == "sources")
        self.assertTrue(sources["cache_hit"])
        self.assertEqual(sources["retrieval_query"], "first query")
        entry = self.client.get("/answer-cache", headers=ADMIN).json()["entries"][0]
        self.assertTrue(entry["pinned"])
        self.assertEqual(entry["key"], sources["cache_key"])

        # Counted as cached without generating anything.
        calls = len(self.llm.calls)
        self.assertEqual(self.warm_dialog(dry_run=True), {"jobs": 1, "cached": 1})
        self.assertEqual(self.warm_dialog()["cached"], 1)
        self.assertEqual(len(self.llm.calls), calls)

    def test_force_regenerates_the_answer_with_the_same_query(self) -> None:
        self.warm_dialog()
        self.llm.utility_answer = "another query"
        status = self.warm_dialog(force=True)
        self.assertEqual(status["generated"], 1, status)
        self.assertEqual(len(self.transform_calls()), 1)
        self.assertEqual(len(self.client.get("/answer-cache", headers=ADMIN).json()["entries"]), 1)

    def test_script_warming_over_http_hits_the_browser_entry(self) -> None:
        body = request_body(self.app_settings, self.wp, self.profile, self.provider, "", QUESTION, None)
        job = Job(self.wp["id"], self.profile["id"], body["model"], QUESTION, body,
                  transform_body(body, auto_transform_action(self.profile)))

        def transform(request):
            response = self.client.post("/query-transform", json=request)
            self.assertEqual(response.status_code, 200, response.text)
            return response.json()

        self.assertEqual(warm(self.stream, self.cache, job, False, transform), "vygenerováno")
        self.llm.utility_answer = "another query"
        transformed = self.browser_transform()["transformed_query"]
        sources = next(data for name, data in self.browser_answer(transformed) if name == "sources")
        self.assertTrue(sources["cache_hit"])

    def test_a_failed_transform_is_an_error(self) -> None:
        body = request_body(self.app_settings, self.wp, self.profile, self.provider, "", QUESTION, None)
        job = Job(self.wp["id"], self.profile["id"], body["model"], QUESTION, body, {"action_id": "x"})

        def failing(_request):
            raise RuntimeError("upstream down")

        self.assertEqual(warm(self.stream, self.cache, job, False, failing), "chyba: úprava dotazu: upstream down")
        self.assertEqual(warm(self.stream, self.cache, job, False), "chyba: úpravu dotazu nelze spustit")
        self.assertEqual(self.cache.count(), 0)


if __name__ == "__main__":
    unittest.main()
