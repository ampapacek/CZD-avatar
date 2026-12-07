"""/chat: the same turn as /chat/stream, answered at once."""

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import app.analytics as analytics_module
from app import auth, main
from app.api import accounts as accounts_api
from app.api import chat as chat_api
from app.api import deps
from app.accounts import AccountStore, LoginThrottle
from app.chat.answer_cache import AnswerCache
from app.llm.client import ANSWER, REASONING
from app.retrieval.base import Snippet
from scripts.usage_report import load_events
from tests.fake_llm import FakeLLM, fake_llm

QUESTION = {"question": "Kdo byl Jan Hus?"}


def snippet(index: int) -> Snippet:
    return Snippet(
        id=f"chunk-{index}",
        citation_id=str(index),
        text=f"Jan Hus byl kazatel {index}.",
        score=1.0 - index / 10,
        metadata={"title": f"Dokument {index}", "source_path": f"doc-{index}.pdf"},
    )


class BlockingChatTestCase(unittest.TestCase):
    """/chat with a fake LLM, the fake retriever and a temporary answer cache."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.cache = AnswerCache(Path(self.tmp.name) / "cache.sqlite3", ttl_seconds=3600, max_entries=100)
        self.llm = FakeLLM([(REASONING, "Přemýšlím."), (ANSWER, "Jan Hus byl "), (ANSWER, "kazatel [1].")])
        self.retriever = deps.pipeline.retrievers.get("msearch")
        self.retriever.snippets = [snippet(1), snippet(2)]
        self.slept: list[float] = []
        self.contexts = [
            fake_llm(self.llm),
            patch.object(deps, "get_answer_cache", lambda: self.cache),
            patch.object(chat_api, "_replay_sleep", self.slept.append),
        ]
        for context in self.contexts:
            context.__enter__()
        self.client = TestClient(main.app)

    def tearDown(self) -> None:
        for context in reversed(self.contexts):
            context.__exit__(None, None, None)
        self.tmp.cleanup()

    def ask(self, **body):
        return self.client.post("/chat", json={**QUESTION, **body})


class BlockingChatTests(BlockingChatTestCase):
    def test_returns_the_whole_answer_with_its_sources(self) -> None:
        response = self.ask()

        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["answer"], "Jan Hus byl kazatel [1].")
        self.assertEqual(body["reasoning"], "Přemýšlím.")
        self.assertEqual([chunk["chunk_id"] for chunk in body["used_chunks"]], ["chunk-1", "chunk-2"])
        self.assertEqual(body["retrieved_chunks"], body["used_chunks"])
        self.assertEqual(len(body["sources"]), 2)
        self.assertEqual(body["model"], "test-model")
        self.assertEqual(body["finish_reason"], "stop")
        self.assertEqual(body["retrieval_query"], "Kdo byl Jan Hus?")
        self.assertEqual([call["query"] for call in self.retriever.calls], ["Kdo byl Jan Hus?"])

    def test_answers_the_same_as_the_stream(self) -> None:
        blocking = self.ask(bypass_cache=True).json()
        stream = self.client.post("/chat/stream", json={**QUESTION, "bypass_cache": True}).text
        done = json.loads(stream.split("event: done\ndata: ")[1].split("\n\n")[0])

        timings = {"response_time_seconds", "generation_time_seconds"}
        self.assertEqual(
            {name: value for name, value in blocking.items() if name not in timings},
            {name: value for name, value in done.items() if name not in timings},
        )
        self.assertEqual(self.llm.answer_calls[0]["messages"], self.llm.answer_calls[1]["messages"])

    def test_second_identical_request_comes_from_the_cache_without_pauses(self) -> None:
        first = self.ask().json()
        second = self.ask().json()

        self.assertEqual((first["cache_hit"], second["cache_hit"]), (False, True))
        self.assertEqual(second["cache_key"], first["cache_key"])
        self.assertEqual(second["answer"], first["answer"])
        self.assertEqual(second["used_chunks"], first["used_chunks"])
        self.assertEqual((len(self.llm.calls), len(self.retriever.calls)), (1, 1))
        self.assertEqual(self.slept, [])

    def test_the_stream_replays_what_the_blocking_request_stored(self) -> None:
        self.ask()
        stream = self.client.post("/chat/stream", json=QUESTION).text

        self.assertIn('"cache_hit": true', stream)
        self.assertEqual(len(self.llm.calls), 1)

    def test_bypass_generates_again(self) -> None:
        self.ask()
        self.assertFalse(self.ask(bypass_cache=True).json()["cache_hit"])
        self.assertEqual(len(self.llm.calls), 2)

    def test_a_cut_answer_is_returned_with_a_warning_but_not_cached(self) -> None:
        self.llm.finish_reason = "length"

        body = self.ask().json()

        self.assertEqual(body["finish_reason"], "length")
        self.assertIn("nebyla dokončena", body["chunk_budget_warnings"][-1])
        self.assertEqual(self.cache.count(), 0)

    def test_follow_up_rewrites_the_query_like_the_stream(self) -> None:
        self.llm.utility_answer = "Co dělal Jan Hus potom?"

        body = self.ask(
            question="A co potom?",
            conversation_history=[
                {"role": "user", "content": "Kdo byl Jan Hus?"},
                {"role": "assistant", "content": "Reformátor."},
            ],
            rewrite_query_for_retrieval=True,
        ).json()

        self.assertTrue(body["retrieval_query_rewrite_attempted"])
        self.assertEqual(body["retrieval_query"], "Co dělal Jan Hus potom?")
        self.assertEqual(body["answer_question"], "A co potom?")
        self.assertEqual([call["query"] for call in self.retriever.calls], ["Co dělal Jan Hus potom?"])


class BlockingChatErrorTests(BlockingChatTestCase):
    def test_a_prompt_over_the_budget_is_a_400_with_the_budget_detail(self) -> None:
        response = self.ask(question="x" * 10000, context_window_tokens=1024, output_token_budget_short=384)

        self.assertEqual(response.status_code, 400)
        self.assertIn("over_by_tokens", response.json()["detail"])
        self.assertEqual((self.llm.calls, self.retriever.calls), ([], []))

    def test_an_empty_retrieval_query_is_a_400(self) -> None:
        response = self.ask(retrieval_query="  ")

        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.llm.calls, [])

    def test_a_model_that_needs_a_key_is_a_400(self) -> None:
        response = self.ask(model="not-a-public-model")

        self.assertEqual(response.status_code, 400)
        self.assertIn("requires your own API key", response.json()["detail"])

    def test_a_failing_llm_is_a_500_and_nothing_is_cached(self) -> None:
        self.llm.error = RuntimeError("upstream died")

        response = self.ask()

        self.assertEqual(response.status_code, 500)
        self.assertNotIn("upstream died", response.json()["detail"])
        self.assertIn("kód ", response.json()["detail"])
        self.assertEqual(self.cache.count(), 0)


class BlockingChatAnalyticsTests(BlockingChatTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.previous_writer = analytics_module._writer
        self.writer = analytics_module.configure(True, Path(self.tmp.name) / "events", "test-instance")
        self.contexts.append(patch.object(deps, "analytics", self.writer))
        self.contexts[-1].__enter__()

    def tearDown(self) -> None:
        analytics_module._writer = self.previous_writer
        super().tearDown()

    def turn(self, turn_id: str) -> dict:
        events = load_events(list((Path(self.tmp.name) / "events").glob("usage-*.jsonl")))[0]
        turns = [event for event in events if event["event"] == "turn" and event["turn_id"] == turn_id]
        self.assertEqual(len(turns), 1)
        return turns[0]

    def test_one_turn_is_recorded_as_blocking_with_the_token_budget(self) -> None:
        response = self.client.post("/chat", headers={"X-Turn-Id": "turn-1"}, json=QUESTION)

        self.assertEqual(response.status_code, 200, response.text)
        turn = self.turn("turn-1")
        self.assertEqual((turn["status"], turn["mode"], turn["http_status"]), ("ok", "blocking", 200))
        self.assertFalse(turn["cache_hit"])
        self.assertEqual(turn["used_chunk_count"], 2)
        self.assertGreater(turn["usable_input_tokens"], 0)

    def test_a_cache_hit_is_recorded(self) -> None:
        self.client.post("/chat", json=QUESTION)
        self.client.post("/chat", headers={"X-Turn-Id": "turn-2"}, json=QUESTION)

        self.assertTrue(self.turn("turn-2")["cache_hit"])

    def test_a_failed_turn_records_the_status_the_client_got(self) -> None:
        self.client.post(
            "/chat",
            headers={"X-Turn-Id": "turn-3"},
            json={"question": "x" * 10000, "context_window_tokens": 1024, "output_token_budget_short": 384},
        )
        self.llm.error = RuntimeError("upstream died")
        self.client.post("/chat", headers={"X-Turn-Id": "turn-4"}, json=QUESTION)

        budget, failed = self.turn("turn-3"), self.turn("turn-4")
        self.assertEqual((budget["status"], budget["http_status"], budget["error_code"]), ("error", 400, "token_budget"))
        self.assertEqual((failed["status"], failed["http_status"]), ("error", 500))


class BlockingChatQuotaTests(BlockingChatTestCase):
    """Accounts on, with one request a day."""

    def setUp(self) -> None:
        super().setUp()
        self.store = AccountStore(Path(self.tmp.name) / "users.sqlite3")
        auth.set_store(self.store)
        self.contexts += [
            patch.object(deps.settings, "auth_enabled", True),
            patch.object(deps.settings, "user_daily_request_limit", 1),
            patch.object(accounts_api, "login_throttle", LoginThrottle()),
        ]
        for context in self.contexts[-3:]:
            context.__enter__()
        self.client = TestClient(main.app, base_url="https://testserver")
        self.user = self.store.create_user("jan@seznam.cz", "user password")
        self.client.post("/auth/login", json={"email": "jan@seznam.cz", "password": "user password"})

    def tearDown(self) -> None:
        auth.set_store(None)
        super().tearDown()

    def test_a_generated_answer_is_counted_and_a_cached_one_is_free(self) -> None:
        first = self.ask()
        self.assertEqual(first.headers[auth.QUOTA_HEADER], "0")

        hit = self.ask()
        self.assertEqual(hit.status_code, 200)
        self.assertTrue(hit.json()["cache_hit"])
        self.assertNotIn(auth.QUOTA_HEADER, hit.headers)
        self.assertEqual(self.store.requests_today(self.user.id), 1)

        over = self.ask(question="Jiná otázka?")
        self.assertEqual(over.status_code, 429)
        self.assertEqual(over.headers[auth.QUOTA_HEADER], "0")


class ScriptTests(BlockingChatTestCase):
    """The scripts answer in-process, through the same turn as /chat."""

    def run_script(self, module, *argv: str) -> str:
        output = io.StringIO()
        with patch.object(sys, "argv", [module.__name__, *argv]), contextlib.redirect_stdout(output):
            module.main()
        return output.getvalue()

    def test_ask_prints_the_answer_and_its_sources(self) -> None:
        from scripts import ask

        output = self.run_script(ask, "Kdo byl Jan Hus?", "--top-k", "1")

        self.assertIn("Jan Hus byl kazatel [1].", output)
        self.assertIn("- [Z1] Dokument 1", output)
        self.assertNotIn("Dokument 2", output)
        self.assertEqual(self.retriever.calls[0]["limit"], 1)

    def test_ask_without_sources_does_not_retrieve(self) -> None:
        from scripts import ask

        output = self.run_script(ask, "Kdo byl Jan Hus?", "--no-sources")

        self.assertNotIn("Zdroje:", output)
        self.assertEqual(self.retriever.calls, [])

    def test_ask_reports_a_rejected_turn(self) -> None:
        from scripts import ask

        self.llm.error = RuntimeError("upstream died")
        with self.assertRaises(SystemExit) as raised:
            self.run_script(ask, "Kdo byl Jan Hus?")

        self.assertTrue(str(raised.exception).startswith("Error: Interní chyba"))
        self.assertNotIn("upstream died", str(raised.exception))

    def test_batch_answers_writes_every_answer(self) -> None:
        from scripts import batch_answers

        questions = Path(self.tmp.name) / "questions.txt"
        questions.write_text("Kdo byl Jan Hus?\n\nKdo byl Jan Žižka?\n", encoding="utf-8")
        output = Path(self.tmp.name) / "answers.txt"

        self.run_script(batch_answers, "--questions", str(questions), "--output", str(output), "--length", "short")

        text = output.read_text(encoding="utf-8")
        self.assertIn("Q1: Kdo byl Jan Hus?\nA1: Jan Hus byl kazatel [1].", text)
        self.assertIn("Q2: Kdo byl Jan Žižka?", text)
        self.assertIn("- [Z1] Dokument 1", text)
        self.assertEqual(len(self.llm.calls), 2)


if __name__ == "__main__":
    unittest.main()
