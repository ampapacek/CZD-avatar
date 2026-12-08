import asyncio
import threading
import time
import unittest
from unittest.mock import patch

import httpx

from app.api.streaming import iterate_and_close
from app.llm.client import ANSWER, IDLE, LLMBusyError, OpenAICompatibleLLM


def _events(closed: threading.Event):
    try:
        for index in range(100):
            yield index
    finally:
        closed.set()


class IterateAndCloseTests(unittest.TestCase):
    def test_yields_everything_then_closes(self) -> None:
        async def run():
            closed = threading.Event()
            items = [item async for item in iterate_and_close(_events(closed))]
            return items, closed.is_set()

        items, closed = asyncio.run(run())
        self.assertEqual(items, list(range(100)))
        self.assertTrue(closed)

    def test_aclose_closes_the_source_generator(self) -> None:
        async def run():
            closed = threading.Event()
            stream = iterate_and_close(_events(closed))
            self.assertEqual(await stream.__anext__(), 0)
            await stream.aclose()
            return closed.is_set()

        self.assertTrue(asyncio.run(run()))

    def test_cancelling_while_waiting_for_an_event_closes_the_source(self) -> None:
        def slow_events(closed: threading.Event, waiting: threading.Event):
            try:
                yield 0
                waiting.set()
                time.sleep(0.3)
                yield 1
            finally:
                closed.set()

        async def run():
            closed, waiting = threading.Event(), threading.Event()

            async def consume():
                async for _ in iterate_and_close(slow_events(closed, waiting)):
                    pass

            task = asyncio.create_task(consume())
            while not waiting.is_set():
                await asyncio.sleep(0.01)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            return closed.is_set()

        self.assertTrue(asyncio.run(run()))

    def test_dropping_the_stream_after_a_cancelled_send_closes_the_source(self) -> None:
        async def run():
            closed = threading.Event()
            started = asyncio.Event()

            async def consume():
                async for _ in iterate_and_close(_events(closed)):
                    started.set()
                    await asyncio.sleep(10)

            task = asyncio.create_task(consume())
            await started.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            for _ in range(50):
                if closed.is_set():
                    break
                await asyncio.sleep(0.02)
            return closed.is_set()

        self.assertTrue(asyncio.run(run()))


class KeepAliveTests(unittest.TestCase):
    """A provider that sends only keep-alive lines while it thinks (OpenRouter
    does, for minutes) must not keep a cancelled stream open: the stream has
    to pause on each such line, because it can only be closed at a pause."""

    BASE_URL = "https://provider.example/v1"

    def _client(self, body, sent: list[int]):
        def counted():
            for index, chunk in enumerate(body):
                sent.append(index)
                yield chunk

        real_client = httpx.Client

        def make_client(*args, **kwargs):
            return real_client(transport=httpx.MockTransport(
                lambda request: httpx.Response(
                    200, request=request, content=counted(), headers={"content-type": "text/event-stream"}
                )
            ))

        return patch("app.llm.client.httpx.Client", side_effect=make_client)

    def test_closing_during_keep_alives_ends_the_upstream_call(self) -> None:
        client = OpenAICompatibleLLM("key", "m", self.BASE_URL, concurrency_limits={self.BASE_URL: 1})
        body = [b": OPENROUTER PROCESSING\n\n"] * 1000 + [b'data: {"choices":[{"delta":{"content":"late"}}]}\n\n']
        sent: list[int] = []
        with self._client(body, sent):
            stream = iter(client.stream_generate([{"role": "user", "content": "q"}]))
            self.assertEqual(next(stream), (IDLE, ""))
            stream.close()
            # Stopped at the first keep-alive instead of reading on to the answer.
            self.assertLess(len(sent), 10)
            # The provider's concurrency slot is free again.
            try:
                list(client.stream_generate([{"role": "user", "content": "q"}]))
            except LLMBusyError:
                self.fail("the closed stream still holds the slot")

    def test_idle_chunks_carry_no_text_and_the_answer_is_unchanged(self) -> None:
        client = OpenAICompatibleLLM("key", "m", self.BASE_URL)
        body = [
            b": PROCESSING\n\n",
            b'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
            b'data: {"choices":[{"delta":{"content":"answer"}}]}\n\n',
            b"data: [DONE]\n\n",
        ]
        with self._client(body, []):
            chunks = list(client.stream_generate([{"role": "user", "content": "q"}]))
        self.assertEqual(chunks, [(IDLE, ""), (IDLE, ""), (ANSWER, "answer")])

    def test_the_chat_stream_sends_keep_alives_as_sse_comments(self) -> None:
        from fastapi.testclient import TestClient

        from app import main

        body = [b": PROCESSING\n\n", b'data: {"choices":[{"delta":{"content":"answer"}}]}\n\n', b"data: [DONE]\n\n"]
        with (
            patch("app.api.deps.resolve_llm_request", return_value=(
                "provider-1", "requested-model", "server-key", self.BASE_URL
            )),
            patch("app.api.deps.enforce_collection_policy"),
            self._client(body, []),
        ):
            response = TestClient(main.app).post(
                "/chat/stream", json={"question": "q", "wp_id": "WP1-historie", "retrieval": {"top_k": 0}}
            )
        self.assertEqual(response.status_code, 200)
        self.assertIn(": keepalive\n\n", response.text)
        self.assertNotIn("event: keepalive", response.text)
        self.assertIn('"answer": "answer"', response.text)


if __name__ == "__main__":
    unittest.main()
