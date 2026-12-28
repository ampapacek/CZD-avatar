"""The chat turn around an answer strategy: what `run_turn` adds to the
strategy's events, and what it records when a turn fails or is abandoned."""

from __future__ import annotations

import unittest

from fastapi import HTTPException

from app.analytics import AnalyticsContext
from app.api import chat as chat_api
from app.api import deps
from app.chat.turn import DONE, ERROR, SOURCES, STATUS, TOKEN, TurnDeps, TurnEvent, run_turn
from app.models import ChatRequest

RESPONSE = {
    "answer": "Jan Hus byl kazatel.",
    "upstream_model": "upstream",
    "retrieval_query_was_rewritten": False,
    "retrieval_query_rewrite_attempted": False,
    "retrieval_query_rewrite_skip_reason": None,
    "chunk_budget_warnings": [],
    "token_budget": {"context_window_tokens": 8000},
    "finish_reason": "stop",
}


class _Analytics:
    def __init__(self) -> None:
        self.records: list[dict[str, object]] = []

    def event(self, event, context=None, **fields):
        self.records.append({"event": event, **fields})


class _Pipeline:
    reranker_config = None

    def retrieval_enabled(self, *, use_sources: bool, top_k: int | None) -> bool:
        return use_sources


class RunTurnTest(unittest.TestCase):
    def setUp(self) -> None:
        self.analytics = _Analytics()
        self.policy_checks: list[tuple] = []
        self.closed = False

    def deps(self, **overrides) -> TurnDeps:
        values = dict(
            settings=deps.settings,
            pipeline=_Pipeline(),
            analytics=self.analytics,
            resolve_llm=lambda request: ("test", "test-model", "key", "https://llm.test.invalid/v1"),
            enforce_collection_policy=lambda *args: self.policy_checks.append(args),
            reasoning_payload=lambda model, provider, effort: {},
            answer_cache=lambda: None,
            count_request=lambda: {"X-Quota": "7"},
            replay_sleep=lambda seconds: None,
        )
        values.update(overrides)
        return TurnDeps(**values)

    def run_turn(self, strategy, request: ChatRequest | None = None, **overrides):
        return run_turn(
            request or ChatRequest(question="Kdo byl Jan Hus?"),
            deps=self.deps(**overrides),
            analytics_context=AnalyticsContext("request", None, None, None, "api", "test"),
            fields={"operation": "chat"},
            store_in_cache=True,
            answer=strategy,
        )

    def strategy(self, ctx, progress):
        try:
            yield TurnEvent(STATUS, {"phase": "thinking"})
            yield TurnEvent(STATUS, {"phase": "searching"})
            yield TurnEvent(SOURCES, {"sources": []})
            progress.answer = "Jan Hus byl kazatel."
            yield TurnEvent(TOKEN, {"text": progress.answer})
            yield TurnEvent(DONE, dict(RESPONSE))
        finally:
            self.closed = True

    def test_events_of_any_strategy_pass_through_with_the_cache_fields_added(self) -> None:
        events, headers = self.run_turn(self.strategy)
        events = list(events)

        self.assertEqual(headers, {"X-Quota": "7"})
        self.assertEqual([event.kind for event in events], [STATUS, STATUS, SOURCES, TOKEN, DONE])
        self.assertEqual(events[2].payload, {"sources": [], "cache_hit": False, "cache_key": None})
        self.assertEqual(events[4].payload, {**RESPONSE, "cache_hit": False, "cache_key": None})
        (record,) = self.analytics.records
        self.assertEqual((record["status"], record["provider"], record["upstream_model"]), ("ok", "test", "upstream"))
        self.assertEqual(len(self.policy_checks), 1)

    def test_no_policy_check_without_sources(self) -> None:
        events, _ = self.run_turn(self.strategy, ChatRequest(question="Kdo byl Jan Hus?", use_sources=False))
        list(events)

        self.assertEqual(self.policy_checks, [])

    def test_closing_the_stream_closes_the_strategy_and_records_a_cancelled_turn(self) -> None:
        events, _ = self.run_turn(self.strategy)
        for _ in range(4):
            next(events)
        with self.assertLogs("app.chat.turn", level="INFO") as logs:
            events.close()

        self.assertTrue(self.closed)
        self.assertTrue(any("Chat cancelled by the client" in line for line in logs.output))
        (record,) = self.analytics.records
        self.assertEqual((record["status"], record["error_code"]), ("cancelled", "client_cancelled"))
        self.assertEqual(record["answer_chars"], len("Jan Hus byl kazatel."))

    def test_a_failing_strategy_ends_the_stream_with_an_error_event(self) -> None:
        def failing(ctx, progress):
            yield TurnEvent(STATUS, {"phase": "thinking"})
            raise RuntimeError("upstream exploded")

        events, _ = self.run_turn(failing)
        events = list(events)

        self.assertEqual([event.kind for event in events], [STATUS, ERROR])
        detail = events[1].payload["detail"]
        self.assertNotIn("upstream exploded", detail)
        self.assertIn("kód ", detail)
        self.assertEqual(self.analytics.records[0]["status"], "error")

    def test_every_turn_records_whether_it_is_a_follow_up(self) -> None:
        def failing(ctx, progress):
            raise RuntimeError("upstream died")
            yield

        requests = {
            "first": ({}, False),
            "blank summary": ({"conversation_summary": " "}, False),
            "history": ({"conversation_history": [{"role": "user", "content": "Ahoj"}]}, True),
            "summary": ({"conversation_summary": "Mluvili jsme o Husovi."}, True),
        }
        for name, (conversation, expected) in requests.items():
            with self.subTest(name):
                self.analytics.records.clear()
                request = ChatRequest(question="A kdy zemřel?", **conversation)
                list(self.run_turn(self.strategy, request)[0])
                list(self.run_turn(failing, request)[0])
                cancelled, _ = self.run_turn(self.strategy, request)
                next(cancelled)
                cancelled.close()
                self.assertEqual(
                    [(record["status"], record["is_follow_up"]) for record in self.analytics.records],
                    [("ok", expected), ("error", expected), ("cancelled", expected)],
                )

    def test_an_unresolved_model_is_reported_inside_the_stream(self) -> None:
        def refuse(request):
            raise HTTPException(status_code=400, detail="Neznámý model.")

        events, _ = self.run_turn(self.strategy, resolve_llm=refuse)
        events = list(events)

        self.assertEqual([(event.kind, event.payload) for event in events], [(ERROR, {"detail": "Neznámý model."})])

    def test_a_request_over_the_daily_limit_raises_before_the_stream(self) -> None:
        def over_limit():
            raise HTTPException(status_code=429, detail="Limit.")

        with self.assertRaises(HTTPException):
            self.run_turn(self.strategy, count_request=over_limit)


class SseStreamTest(unittest.TestCase):
    def test_closing_the_sse_stream_closes_the_turn(self) -> None:
        closed = []

        def turn():
            try:
                yield TurnEvent(TOKEN, {"text": "a"})
                yield TurnEvent(TOKEN, {"text": "b"})
            finally:
                closed.append(True)

        stream = chat_api._sse_stream(turn())
        self.assertEqual(next(stream), 'event: token\ndata: {"text": "a"}\n\n')
        stream.close()

        self.assertEqual(closed, [True])


if __name__ == "__main__":
    unittest.main()
