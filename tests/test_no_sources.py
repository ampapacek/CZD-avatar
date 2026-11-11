"""Answering without sources ("Bez zdrojů"): retrieval off, the same as top_k=0."""

import json
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.chat.prompts import NO_SOURCES_CONTEXT, build_messages
from app.instance import restricted_remote_collection_ids
from tests.fake_llm import FakeLLM, fake_llm


class NoSourcesMessagesTests(unittest.TestCase):
    def test_empty_context_tells_the_model_to_answer_from_its_knowledge(self) -> None:
        messages = build_messages("Kdo byl Jan Hus?", [], user_prompt_template="{question}\n{retrieved_snippets}")

        self.assertEqual(messages[-1]["content"], f"Kdo byl Jan Hus?\n{NO_SOURCES_CONTEXT}")

    def test_empty_prompts_fall_back_to_the_defaults(self) -> None:
        messages = build_messages("Otázka?", [], system_prompt="", user_prompt_template="")

        self.assertEqual(messages[0]["role"], "system")
        self.assertIn("RAG", messages[0]["content"])
        self.assertIn(NO_SOURCES_CONTEXT, messages[-1]["content"])


class NoSourcesChatTests(unittest.TestCase):
    def _chat(self, **body) -> tuple[dict, FakeLLM]:
        from app import main
        from app.api import deps

        with fake_llm() as llm:
            response = TestClient(main.app).post("/chat", json=body)
        self.assertEqual(response.status_code, 200, response.text)
        self.retriever = deps.pipeline.retrievers.get("msearch")
        return response.json(), llm

    def test_no_sources_and_top_k_zero_skip_retrieval_and_the_rewrite_alike(self) -> None:
        for top_k, use_sources in ((10, False), (0, True)):
            with self.subTest(top_k=top_k, use_sources=use_sources):
                response, llm = self._chat(
                    question="A co potom?",
                    conversation_history=[
                        {"role": "user", "content": "Kdo byl Jan Hus?"},
                        {"role": "assistant", "content": "Reformátor."},
                    ],
                    rewrite_query_for_retrieval=True,
                    retrieval={"top_k": top_k},
                    use_sources=use_sources,
                )

                # Only the answer call: no query rewrite, no retrieval.
                self.assertEqual(self.retriever.calls, [])
                self.assertEqual(len(llm.calls), 1)
                messages = llm.calls[0]["messages"]
                self.assertEqual(messages[0]["role"], "system")
                self.assertIn(NO_SOURCES_CONTEXT, messages[-1]["content"])
                self.assertEqual(response["sources"], [])
                self.assertFalse(response["retrieval_query_rewrite_attempted"])
                self.assertEqual(response["retrieval_query_rewrite_skip_reason"], "no_sources")

    def test_a_query_transform_can_still_drive_the_answer(self) -> None:
        response, llm = self._chat(
            question="Původní dotaz",
            retrieval={"top_k": 10},
            retrieval_query="Translated question",
            use_retrieval_query_for_answer=True,
            use_sources=False,
            user_prompt_template="{question}",
        )

        self.assertEqual(response["answer_question"], "Translated question")
        self.assertEqual(llm.calls[0]["messages"][-1]["content"], "Translated question")


class NoSourcesEndpointTests(unittest.TestCase):
    def _stream(self, body: dict) -> tuple[str, list]:
        from app import main
        from app.api import deps

        upstream_bodies = []

        def stream_handler(request):
            upstream_bodies.append(json.loads(request.content))
            return httpx.Response(
                200,
                request=request,
                text='data: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: [DONE]\n\n',
                headers={"content-type": "text/event-stream"},
            )

        with (
            # A provider outside the WP's allowed_providers, with its restricted collection.
            patch("app.api.deps.resolve_llm_request", return_value=(
                "provider-1", "requested-model", "server-key", "https://provider.example/v1"
            )),
            patch(
                "app.llm.client.httpx.Client",
                return_value=httpx.Client(transport=httpx.MockTransport(stream_handler)),
            ),
        ):
            response = TestClient(main.app).post(
                "/chat/stream",
                json={
                    "question": "Co je mediální gramotnost?",
                    "wp_id": "WP2-média",
                    "user_prompt_template": "{question}\n{retrieved_snippets}",
                    **body,
                    "retrieval": {"collection": next(iter(restricted_remote_collection_ids())), **body.get("retrieval", {})},
                },
            )
        self.assertEqual(deps.pipeline.retrievers.get("msearch").calls, [])
        return response.text, upstream_bodies

    def test_stream_skips_retrieval_and_the_provider_restriction(self) -> None:
        for body in ({"use_sources": False, "retrieval": {"top_k": 10}}, {"retrieval": {"top_k": 0}}):
            with self.subTest(**body):
                text, upstream_bodies = self._stream(body)

                events = [line for line in text.splitlines() if line.startswith("event: ")]
                self.assertIn("event: done", events)
                self.assertNotIn("event: error", events)
                self.assertNotIn('"phase": "retrieval"', text)
                self.assertEqual(
                    upstream_bodies[0]["messages"][-1],
                    {"role": "user", "content": f"Co je mediální gramotnost?\n{NO_SOURCES_CONTEXT}"},
                )


if __name__ == "__main__":
    unittest.main()
