import json
import tempfile
import threading
import unittest
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

import app.analytics as analytics_module
from app import main
from app.analytics import AnalyticsContext, AnalyticsWriter, question_metadata, sha256_text
from app.api import deps
from app.llm.client import OpenAICompatibleLLM
from scripts.usage_report import build_parser, build_report, filter_events, load_events, percentile


class AnalyticsWriterTests(unittest.TestCase):
    def test_monthly_file_complete_lines_and_unique_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            writer = AnalyticsWriter(True, Path(tmp), "test")
            context = AnalyticsContext("request", "turn", "browser", "session", "ui", "test")
            now = datetime(2026, 9, 1, tzinfo=UTC)
            records = [writer.event("app_open", context, status="ok") for _ in range(2)]
            # event() uses the actual clock; exercise explicit UTC rotation separately.
            writer.write({"schema_version": 1, "event": "turn", "ts": "2026-09-01T00:00:00Z"}, now=now)
            self.assertTrue((Path(tmp) / "usage-2026-09.jsonl").exists())
            self.assertNotEqual(records[0]["event_id"], records[1]["event_id"])
            current_file = next(path for path in Path(tmp).glob("usage-*.jsonl") if path.name != "usage-2026-09.jsonl")
            parsed = [json.loads(line) for line in current_file.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(len(parsed), 2)
            self.assertTrue(all(item["schema_version"] == 1 for item in parsed))

    def test_concurrent_writes_are_valid_json_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            writer = AnalyticsWriter(True, Path(tmp), "test")
            threads = [threading.Thread(target=lambda n=n: [writer.event("turn", value=n) for _ in range(30)]) for n in range(8)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            path = next(Path(tmp).glob("usage-*.jsonl"))
            lines = path.read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(lines), 240)
            self.assertEqual(len([json.loads(line) for line in lines]), 240)

    def test_disabled_and_failed_writes_do_not_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            disabled = AnalyticsWriter(False, Path(tmp), "test")
            disabled.event("turn")
            self.assertEqual(list(Path(tmp).iterdir()), [])
            writer = AnalyticsWriter(True, Path(tmp), "test")
            with patch("app.analytics.os.open", side_effect=PermissionError("no")):
                writer.event("turn")

    def test_question_classification_is_exact_and_deterministic(self):
        questions = [" First question ", "Second question"]
        first = question_metadata("First question", questions)
        repeated = question_metadata("First question", questions)
        edited = question_metadata("first question", questions)
        self.assertEqual(first["question_hash"], repeated["question_hash"])
        self.assertEqual(first["question_list_hash"], repeated["question_list_hash"])
        self.assertTrue(first["is_default_question"])
        self.assertEqual(first["prepared_question_index"], 1)
        self.assertFalse(edited["is_prepared_question"])


class AnalyticsEndpointTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.previous_writer = analytics_module._writer
        self.writer = analytics_module.configure(True, Path(self.tmp.name), "test-instance")
        self.previous_main_writer = deps.analytics
        deps.analytics = self.writer
        self.client = TestClient(main.app)

    def tearDown(self):
        deps.analytics = self.previous_main_writer
        analytics_module._writer = self.previous_writer
        self.tmp.cleanup()

    def events(self):
        paths = list(Path(self.tmp.name).glob("usage-*.jsonl"))
        return load_events(paths)[0]

    def test_app_open_and_api_identity(self):
        response = self.client.get("/settings", headers={"X-App-Open": "1"})
        self.assertEqual(response.status_code, 200)
        event = self.events()[0]
        self.assertEqual(event["event"], "app_open")
        self.assertEqual(event["source"], "api")
        self.assertIsNone(event["client_id"])

    def test_retrieve_stream_logs_one_correlated_turn_without_text(self):
        response = self.client.post(
            "/retrieve/stream",
            headers={"X-Client-Id": "browser-1", "X-Session-Id": "session-1", "X-Turn-Id": "turn-1"},
            json={"question": "secret question", "wp_id": "WP1-historie", "retrieval": {"top_k": 0}},
        )
        self.assertEqual(response.status_code, 200)
        turns = [event for event in self.events() if event["event"] == "turn"]
        self.assertEqual(len(turns), 1)
        self.assertEqual(turns[0]["turn_id"], "turn-1")
        self.assertEqual(turns[0]["source"], "ui")
        self.assertEqual(turns[0]["client_id"], sha256_text("browser-1"))
        self.assertEqual(turns[0]["operation"], "retrieve_only")
        serialized = json.dumps(turns[0])
        self.assertNotIn("browser-1", serialized)
        self.assertNotIn("secret question", serialized)

    def test_a_turn_records_the_retriever_collection_and_options_it_asked_for(self):
        response = self.client.post(
            "/retrieve",
            json={
                "question": "q",
                "wp_id": "WP1-historie",
                "retrieval": {"retriever": "msearch", "collection": "00000000-0000-4000-8000-000000000001", "top_k": 3, "options": {"rescore": True}},
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        (turn,) = [event for event in self.events() if event["event"] == "turn"]
        self.assertEqual(
            {name: turn[name] for name in ("retriever", "collection", "retrieval_options", "top_k")},
            {"retriever": "msearch", "collection": "00000000-0000-4000-8000-000000000001", "retrieval_options": {"rescore": True}, "top_k": 3},
        )
        self.assertNotIn("msearch_collection", turn)

    def test_blocking_and_streaming_llm_calls_are_correlated_without_text(self):
        context = AnalyticsContext("request-1", "turn-1", "browser-1", "session-1", "ui", "test-instance", "provider-1", "server", "answer")
        client = OpenAICompatibleLLM("server-secret-key", "requested-model", "https://provider.example/v1")
        blocking_response = httpx.Response(
            200,
            request=httpx.Request("POST", "https://provider.example/v1/chat/completions"),
            json={"model": "served-model", "choices": [{"message": {"content": "secret answer"}}]},
        )
        from app.analytics import bind_context
        with bind_context(context):
            with patch("app.llm.client.httpx.post", return_value=blocking_response):
                client.generate([{"role": "user", "content": "secret prompt"}])

        def stream_handler(request):
            return httpx.Response(
                200,
                request=request,
                text='data: {"model":"served-stream","choices":[{"delta":{"content":"token"}}]}\n\ndata: [DONE]\n\n',
                headers={"content-type": "text/event-stream"},
            )

        real_client = httpx.Client(transport=httpx.MockTransport(stream_handler))
        with bind_context(context):
            with patch("app.llm.client.httpx.Client", return_value=real_client):
                self.assertEqual(
                    list(client.stream_generate([{"role": "user", "content": "another secret"}])),
                    [("answer", "token")],
                )
        calls = [event for event in self.events() if event["event"] == "upstream_call"]
        self.assertEqual(len(calls), 2)
        self.assertEqual({event["streaming"] for event in calls}, {False, True})
        self.assertTrue(all(event["turn_id"] == "turn-1" for event in calls))
        self.assertTrue(all(event["purpose"] == "answer" for event in calls))
        serialized = json.dumps(calls)
        for secret in ("secret prompt", "secret answer", "another secret", "server-secret-key"):
            self.assertNotIn(secret, serialized)

    def test_blocking_chat_flattens_the_token_budget_into_the_turn_event(self):
        # The token budget is a mapping of its own in the response; analytics
        # splats it as kwargs, so a populated budget once made every successful
        # /chat return 500.
        from tests.fake_llm import fake_llm

        with fake_llm():
            response = self.client.post(
                "/chat",
                headers={"X-Turn-Id": "turn-budget"},
                json={"question": "otazka", "wp_id": "WP1-historie", "retrieval": {"top_k": 0}},
            )
        self.assertEqual(response.status_code, 200, response.text)
        turn = next(event for event in self.events() if event.get("turn_id") == "turn-budget")
        self.assertEqual(turn["status"], "ok")
        self.assertEqual(turn["mode"], "blocking")
        self.assertGreater(turn["usable_input_tokens"], 0)
        self.assertEqual(turn["omitted_chunk_count"], 0)

    def test_chat_stream_context_survives_worker_context_changes(self):
        def stream_handler(request):
            return httpx.Response(
                200,
                request=request,
                text=(
                    'data: {"model":"served-stream","choices":[{"delta":{"content":"first "}}]}\n\n'
                    'data: {"model":"served-stream","choices":[{"delta":{"content":"second"}}]}\n\n'
                    "data: [DONE]\n\n"
                ),
                headers={"content-type": "text/event-stream"},
            )

        real_client = httpx.Client(transport=httpx.MockTransport(stream_handler))
        with (
            patch("app.api.deps.resolve_llm_request", return_value=(
                "provider-1", "requested-model", "server-key", "https://provider.example/v1"
            )),
            patch("app.api.deps.enforce_collection_policy"),
            patch("app.llm.client.httpx.Client", return_value=real_client),
        ):
            response = self.client.post(
                "/chat/stream",
                headers={
                    "X-Client-Id": "browser-1",
                    "X-Session-Id": "session-1",
                    "X-Turn-Id": "turn-stream-1",
                },
                json={"question": "secret question", "wp_id": "WP1-historie", "retrieval": {"top_k": 0}},
            )

        self.assertEqual(response.status_code, 200)
        self.assertIn("event: done", response.text)
        self.assertNotIn("event: error", response.text)
        self.assertIn('"answer": "first second"', response.text)
        events = self.events()
        turns = [event for event in events if event["event"] == "turn"]
        calls = [event for event in events if event["event"] == "upstream_call"]
        self.assertEqual(len(turns), 1)
        self.assertEqual(turns[0]["status"], "ok")
        self.assertEqual(turns[0]["turn_id"], "turn-stream-1")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["status"], "ok")
        self.assertEqual(calls[0]["turn_id"], "turn-stream-1")
        self.assertEqual(calls[0]["purpose"], "answer")

    def test_a_users_own_api_url_is_recorded_as_a_custom_provider(self):
        def respond(request):
            if json.loads(request.content).get("stream"):
                return httpx.Response(200, request=request, text='data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: [DONE]\n\n')
            return httpx.Response(200, request=request, json={"choices": [{"message": {"content": "a"}}]})

        own = {
            "question": "q", "wp_id": "WP1-historie", "llm_provider": "custom", "model": "own-model",
            "llm_api_key": "own-key", "llm_base_url": "https://own.example/v1",
        }
        action = {"id": "a", "label": "A", "type": "llm", "description": "", "prompt_template": "Uprav: {question}"}
        for fields, provider in (({}, "custom"), ({"llm_base_url": "https://llm.test.invalid/v1/"}, "test")):
            before = len(self.events())
            with (
                patch("app.chat.request.check_public_base_url"),
                patch("app.chat.request.validate_api_key"),
                patch("app.llm.client.httpx.post", side_effect=lambda url, **kw: respond(httpx.Request("POST", url, json=kw["json"]))),
                patch("app.llm.client.httpx.Client", return_value=httpx.Client(transport=httpx.MockTransport(respond))),
            ):
                chat = self.client.post("/chat/stream", json={**own, **fields, "use_sources": False})
                transform = self.client.post("/query-transform", json={**own, **fields, "prompt_preset_id": "local-1", "action": action})
            self.assertIn("event: done", chat.text)
            self.assertEqual(transform.status_code, 200, transform.text)
            events = self.events()[before:]
            self.assertEqual(
                [(event.get("purpose") or event["event"], event["provider"]) for event in events],
                [("answer", provider), ("turn", provider), ("query_transform", provider)],
            )

    def test_chat_stream_logs_policy_rejection(self):
        from fastapi import HTTPException

        with (
            patch("app.api.deps.resolve_llm_request", return_value=(
                "openrouter", "requested-model", "server-key", "https://openrouter.ai/api/v1"
            )),
            patch(
                "app.api.deps.enforce_collection_policy",
                side_effect=HTTPException(status_code=400, detail="Provider is not allowed for this WP."),
            ),
        ):
            response = self.client.post(
                "/chat/stream",
                headers={
                    "X-Client-Id": "browser-1",
                    "X-Session-Id": "session-1",
                    "X-Turn-Id": "turn-policy-1",
                },
                json={"question": "secret question", "wp_id": "WP2-média", "retrieval": {"top_k": 10}},
            )

        self.assertEqual(response.status_code, 200)
        self.assertIn("event: error", response.text)
        events = self.events()
        turns = [event for event in events if event["event"] == "turn"]
        calls = [event for event in events if event["event"] == "upstream_call"]
        self.assertEqual(len(turns), 1)
        self.assertEqual(turns[0]["status"], "error")
        self.assertEqual(turns[0]["error_code"], "policy_rejected")
        self.assertEqual(turns[0]["http_status"], 200)
        self.assertEqual(turns[0]["turn_id"], "turn-policy-1")
        self.assertEqual(calls, [])


class ProviderUsageTests(unittest.TestCase):
    """The token counts and cost a provider reports, in the ``upstream_call`` event."""

    MESSAGES = [{"role": "user", "content": "q"}]
    USAGE = {
        "prompt_tokens": 84,
        "completion_tokens": 54,
        "total_tokens": 138,
        "cost": 3.372e-05,
        "prompt_tokens_details": {"cached_tokens": 10},
        "completion_tokens_details": {"reasoning_tokens": 44},
    }
    RECORDED = {
        "input_tokens": 84,
        "cached_input_tokens": 10,
        "output_tokens": 54,
        "reasoning_tokens": 44,
        "cost": 3.372e-05,
    }
    NOTHING = dict.fromkeys(RECORDED)

    def setUp(self):
        self.client = OpenAICompatibleLLM("key", "m", "https://provider.example/v1")
        patcher = patch("app.llm.client.emit")
        self.emit = patcher.start()
        self.addCleanup(patcher.stop)

    def recorded(self):
        """The status and usage fields of the one event since the last call."""

        self.emit.assert_called_once()
        fields = self.emit.call_args.kwargs
        self.emit.reset_mock()
        return fields["status"], {name: fields[name] for name in self.RECORDED}

    def generate(self, content="a", headers=None, reasoning="", **body):
        response = httpx.Response(
            200,
            request=httpx.Request("POST", "https://provider.example/v1/chat/completions"),
            headers=headers,
            json={"choices": [{"message": {"content": content, "reasoning": reasoning}}], **body},
        )
        with patch("app.llm.client.httpx.post", return_value=response):
            return self.client.generate(self.MESSAGES)

    def stream(self, *chunks, tail="data: [DONE]\n\n"):
        text = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + tail
        transport = httpx.MockTransport(lambda request: httpx.Response(200, request=request, text=text))
        real_client = httpx.Client(transport=transport)
        with patch("app.llm.client.httpx.Client", return_value=real_client):
            yield from self.client.stream_generate(self.MESSAGES)

    def test_blocking_call(self):
        self.generate(usage=self.USAGE)
        self.assertEqual(self.recorded(), ("ok", self.RECORDED))

    def test_the_cost_may_come_in_a_header(self):
        usage = {"prompt_tokens": 5}
        for value, body_cost, expected in (("9e-05", None, 9e-05), ("9e-05", 0.5, 0.5), ("free", None, None)):
            with self.subTest(value=value, body_cost=body_cost):
                self.generate(headers={"x-litellm-response-cost": value}, usage={**usage, "cost": body_cost})
                self.assertEqual(self.recorded(), ("ok", {**self.NOTHING, "input_tokens": 5, "cost": expected}))

    def test_the_output_estimate_includes_the_visible_reasoning(self):
        self.generate(content="a" * 28, reasoning="b" * 56)
        blocking = self.emit.call_args.kwargs
        list(self.stream(
            {"choices": [{"delta": {"reasoning_content": "b" * 56}}]}, {"choices": [{"delta": {"content": "a" * 28}}]}
        ))
        for fields in (blocking, self.emit.call_args.kwargs):
            self.assertEqual((fields["output_tokens_estimated"], fields["reasoning_tokens_estimated"]), (30, 20))
            self.assertEqual(fields["output_chars"], 28)

    def test_a_paid_answer_without_text_keeps_its_usage(self):
        with self.assertRaises(AttributeError):
            self.generate(content=None, usage=self.USAGE)
        self.assertEqual(self.recorded(), ("error", self.RECORDED))

    def test_streamed_call(self):
        token = {"choices": [{"delta": {"content": "a"}}], "usage": None}
        # OpenRouter repeats the last choice in the usage chunk; the OpenAI format has none there.
        for choices in ([{"delta": {"content": ""}, "finish_reason": "stop"}], []):
            with self.subTest(choices=choices):
                chunks = list(self.stream(token, {"choices": choices, "usage": self.USAGE}, token))
                self.assertEqual([text for kind, text in chunks if kind == "answer"], ["a", "a"])
                self.assertEqual(self.recorded(), ("ok", self.RECORDED))

    def test_a_stream_cancelled_before_the_usage_chunk_has_none(self):
        stream = self.stream({"choices": [{"delta": {"content": "a"}}]}, {"choices": [], "usage": self.USAGE})
        next(stream)
        stream.close()
        self.assertEqual(self.recorded(), ("cancelled", self.NOTHING))

    def test_a_stream_cancelled_after_the_usage_chunk_keeps_it(self):
        stream = self.stream({"choices": [], "usage": self.USAGE}, {"choices": [{"delta": {"content": "a"}}]})
        next(stream)
        stream.close()
        self.assertEqual(self.recorded(), ("cancelled", self.RECORDED))

    def test_missing_or_malformed_values_are_not_recorded(self):
        for usage in (None, "none", [], {}, {"prompt_tokens": "84", "completion_tokens": True, "cost": -1}):
            with self.subTest(usage=usage):
                self.generate(usage=usage)
                self.assertEqual(self.recorded(), ("ok", self.NOTHING))
        self.generate(usage={"prompt_tokens": 5, "completion_tokens": 0, "cost": 0})
        self.assertEqual(
            self.recorded(), ("ok", {**self.NOTHING, "input_tokens": 5, "output_tokens": 0, "cost": 0})
        )


class UsageReportTests(unittest.TestCase):
    def test_report_counts_percentiles_and_skips_bad_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "usage.jsonl"
            path.write_text(
                "\n".join([
                    json.dumps({"schema_version": 1, "event": "app_open", "ts": "2026-08-01T00:00:00Z", "client_id": "b1", "session_id": "s1"}),
                    json.dumps({"schema_version": 1, "event": "turn", "ts": "2026-08-01T00:00:01Z", "wp_id": "WP1", "operation": "chat", "status": "ok", "total_ms": 10, "question_chars": 4}),
                    json.dumps({"schema_version": 1, "event": "turn", "ts": "2026-08-01T00:00:02Z", "wp_id": "WP1", "operation": "chat", "status": "ok", "total_ms": 100, "question_chars": 8}),
                    "not json",
                    json.dumps({"schema_version": 99, "event": "turn"}),
                ]) + "\n",
                encoding="utf-8",
            )
            events, skipped = load_events([path])
            report = build_report(events, skipped)
        self.assertEqual(report["event_count"], 3)
        self.assertEqual(report["skipped_lines"], 2)
        self.assertEqual(percentile([10, 100], .5), 10)
        timing = next(row for row in report["rows"] if row.get("section") == "timings" and row.get("metric") == "total_ms")
        self.assertEqual(timing["p95"], 100)

    def test_cache_hits_are_counted_filtered_and_left_out_of_timings(self):
        events = [
            {"event": "turn", "ts": "2026-08-01T00:00:01Z", "total_ms": 5000},
            {"event": "turn", "ts": "2026-08-01T00:00:02Z", "total_ms": 4000, "cache_hit": False},
            {"event": "turn", "ts": "2026-08-01T00:00:03Z", "total_ms": 10, "cache_hit": True},
        ]
        report = build_report(events, 0)
        hits = {row["cache_hit"]: row["count"] for row in report["rows"] if row.get("section") == "cache_hit"}
        self.assertEqual(hits, {False: 2, True: 1})
        timing = next(row for row in report["rows"] if row.get("section") == "timings" and row.get("metric") == "total_ms")
        self.assertEqual(timing["count"], 2)
        args = build_parser().parse_args(["--cache-hit", "no"])
        self.assertEqual(len(filter_events(events, args)), 2)
        args = build_parser().parse_args(["--cache-hit", "yes"])
        self.assertEqual(filter_events(events, args), events[2:])

    def test_the_collection_filter_reads_old_and_new_records(self):
        events = [
            {"event": "turn", "ts": "2026-08-01T00:00:01Z", "msearch_collection": "c-1"},
            {"event": "turn", "ts": "2026-11-12T00:00:01Z", "collection": "c-1"},
            {"event": "turn", "ts": "2026-11-12T00:00:02Z", "collection": "c-2"},
        ]
        args = build_parser().parse_args(["--collection", "c-1"])
        self.assertEqual(filter_events(events, args), events[:2])
        counts = {row["collection"]: row["count"] for row in build_report(events, 0)["rows"] if row.get("section") == "collection"}
        self.assertEqual(counts, {"c-1": 2, "c-2": 1})


if __name__ == "__main__":
    unittest.main()
