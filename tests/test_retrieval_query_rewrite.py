import json
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.chat.retrieval_query import rewrite_query, rewrite_skip_reason
from app.config import Settings
from app.retrieval.pipeline import RAGPipeline
from tests.fake_llm import FakeLLM, fake_llm


def rewrite(llm: FakeLLM, question: str, *, history, summary=None, enabled=True, max_tokens=1200) -> str:
    return rewrite_query(
        llm,
        question,
        conversation_history=history,
        conversation_summary=summary,
        enabled=enabled,
        model="selected-model",
        api_key="key",
        base_url="https://example.test/v1",
        max_tokens=max_tokens,
    )


def skip_reason(question: str, *, history, max_tokens=1200) -> str | None:
    return rewrite_skip_reason(
        question, conversation_history=history, enabled=True, model="selected-model", max_tokens=max_tokens
    )


class RetrievalQueryRewriteTests(unittest.TestCase):
    def test_disabled_returns_original_question_without_llm_call(self) -> None:
        llm = FakeLLM()

        query = rewrite(
            llm, "A co potom?", history=[{"role": "user", "content": "Mluvili jsme o Janu Husovi."}], enabled=False
        )

        self.assertEqual(query, "A co potom?")
        self.assertEqual(llm.calls, [])

    def test_long_conversation_message_skips_rewrite(self) -> None:
        llm = FakeLLM()
        question = "This long standalone prompt already contains its own context."

        query = rewrite(llm, question, history=[{"role": "assistant", "content": "Earlier answer"}], max_tokens=1)

        self.assertEqual(query, question)
        self.assertEqual(llm.calls, [])

    def _chat(self, llm: FakeLLM | None = None, **body):
        """One /chat turn with a fake LLM; the retriever the app asked is ``self.retriever``."""

        from app import main
        from app.api import deps

        self.retriever = deps.pipeline.retrievers.get("msearch")
        with fake_llm(llm) as used:
            response = TestClient(main.app).post("/chat", json=body)
        return response, used

    def test_long_message_is_still_sent_to_retrieval(self) -> None:
        from app.api import deps

        with patch.object(deps.settings, "conversation_query_rewrite_max_tokens", 1):
            response, llm = self._chat(
                question="A long self-contained message",
                conversation_history=[{"role": "assistant", "content": "Earlier answer"}],
                rewrite_query_for_retrieval=True,
            )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual([call["query"] for call in self.retriever.calls], ["A long self-contained message"])
        self.assertEqual(llm.utility_calls, [])
        self.assertEqual(response.json()["retrieval_query_rewrite_skip_reason"], "question_too_long")

    def test_oversized_current_prompt_stops_before_remote_work(self) -> None:
        response, llm = self._chat(
            question="x" * 10000,
            selections={"length": "short"},
            conversation_history=[{"role": "assistant", "content": "Earlier answer"}],
            rewrite_query_for_retrieval=True,
            context_window_tokens=1024,
            output_token_budget_short=384,
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn("over_by_tokens", response.json()["detail"])
        # No summarisation, no query rewrite, no retrieval, no answer.
        self.assertEqual(llm.calls, [])
        self.assertEqual(self.retriever.calls, [])

    def test_first_conversation_message_returns_original_question(self) -> None:
        llm = FakeLLM()

        query = rewrite(llm, "Kdo byl Jan Hus?", history=[])

        self.assertEqual(query, "Kdo byl Jan Hus?")
        self.assertEqual(llm.calls, [])
        self.assertEqual(skip_reason("Kdo byl Jan Hus?", history=[]), "no_conversation_history")

    def test_long_message_reports_why_rewrite_was_skipped(self) -> None:
        self.assertEqual(
            skip_reason(
                "A long self-contained message",
                history=[{"role": "assistant", "content": "Earlier answer"}],
                max_tokens=1,
            ),
            "question_too_long",
        )

    def test_uses_same_model_and_recent_conversation_for_rewrite(self) -> None:
        llm = FakeLLM(utility_answer='"Jan Hus a jeho vliv"')

        query = rewrite(
            llm,
            "A jaký měl vliv?",
            history=[
                {"role": "user", "content": "Kdo byl Jan Hus?"},
                {"role": "assistant", "content": "Jan Hus byl český reformátor."},
            ],
            summary="Konverzace je o Janu Husovi.",
        )

        self.assertEqual(query, "Jan Hus a jeho vliv")
        self.assertEqual(len(llm.calls), 1)
        self.assertEqual(llm.calls[0]["model"], "selected-model")
        self.assertEqual(llm.calls[0]["api_key"], "key")
        self.assertEqual(llm.calls[0]["base_url"], "https://example.test/v1")
        prompt = llm.calls[0]["messages"][1]["content"]
        self.assertIn("Konverzace je o Janu Husovi.", prompt)
        self.assertIn("Jan Hus byl český reformátor.", prompt)
        self.assertIn("A jaký měl vliv?", prompt)

    def test_explicit_retrieval_query_bypasses_conversation_rewrite(self) -> None:
        response, llm = self._chat(
            question="Původní dotaz",
            retrieval_query="Translated retrieval query",
            conversation_history=[{"role": "assistant", "content": "Earlier answer"}],
            rewrite_query_for_retrieval=True,
            user_prompt_template="{question}",
        )

        body = response.json()
        self.assertEqual([call["query"] for call in self.retriever.calls], ["Translated retrieval query"])
        self.assertEqual(body["original_question"], "Původní dotaz")
        self.assertEqual(body["retrieval_query"], "Translated retrieval query")
        self.assertEqual(body["answer_question"], "Původní dotaz")
        self.assertFalse(body["retrieval_query_rewrite_attempted"])
        # Only the answer call, and it answers the original question.
        self.assertEqual(len(llm.calls), 1)
        self.assertEqual(llm.calls[0]["messages"][-1]["content"], "Původní dotaz")

    def test_explicit_retrieval_query_can_also_drive_answer_generation(self) -> None:
        response, llm = self._chat(
            question="Původní dotaz",
            retrieval_query="Translated retrieval query",
            use_retrieval_query_for_answer=True,
            user_prompt_template="{question}",
        )

        self.assertEqual(response.json()["answer_question"], "Translated retrieval query")
        self.assertEqual(llm.calls[0]["messages"][-1]["content"], "Translated retrieval query")

    def test_pipeline_uses_configured_timeout_for_all_llm_calls(self) -> None:
        settings = Settings(_env_file=None, LLM_TIMEOUT_SECONDS=123)
        pipeline = RAGPipeline(settings)
        providers = {
            "test": {
                "default_model": "model",
                "base_url": "https://example.test/v1",
            }
        }
        with (
            patch("app.retrieval.pipeline.available_llm_providers", return_value=providers),
            patch("app.retrieval.pipeline.resolve_llm_provider", return_value="test"),
            patch("app.retrieval.pipeline.provider_preset", return_value=providers["test"]),
            patch("app.retrieval.pipeline.provider_api_key", return_value="key"),
        ):
            client = pipeline.llm

        self.assertEqual(client.timeout, 123)

    def test_stream_reports_query_rewrite_before_sources(self) -> None:
        from app import main

        # Long enough, with a low trigger, for the conversation to be compacted.
        history = [
            {"role": role, "content": f"{text} {index} " + "slovo " * 60}
            for index in range(8)
            for role, text in (("user", "Otázka"), ("assistant", "Odpověď"))
        ]
        with fake_llm() as llm:
            response = TestClient(main.app).post(
                "/chat/stream",
                json={
                    "question": "And what happened next?",
                    "conversation_history": history,
                    "rewrite_query_for_retrieval": True,
                    "conversation_summary_trigger_tokens": 256,
                    "context_window_tokens": 4096,
                    "wp_id": "WP1-historie",
                    "retrieval": {"top_k": 2},
                },
            )

        events = [line for line in response.text.splitlines() if line.startswith("event: ")]
        phases = [
            json.loads(data.removeprefix("data: "))["phase"]
            for name, data in zip(response.text.splitlines(), response.text.splitlines()[1:], strict=False)
            if name == "event: status"
        ]
        self.assertEqual(phases, ["query_rewrite", "retrieval", "conversation_compaction"])
        self.assertLess(events.index("event: status"), events.index("event: sources"))
        self.assertIn('"retrieval_query_rewrite_attempted": true', response.text)
        self.assertIn('"retrieval_query": "rewritten query"', response.text)
        self.assertIn("event: done", events)
        self.assertNotIn("event: error", events)
        # The rewrite and the summary, then the answer.
        self.assertEqual([call["streamed"] for call in llm.calls], [False, False, True])

    def test_stream_rejects_oversized_prompt_before_rewrite_or_retrieval(self) -> None:
        from app import main
        from app.api import deps

        retriever = deps.pipeline.retrievers.get("msearch")
        with fake_llm() as llm:
            response = TestClient(main.app).post(
                "/chat/stream",
                json={
                    "question": "x" * 10000,
                    "conversation_history": [{"role": "assistant", "content": "Earlier answer"}],
                    "rewrite_query_for_retrieval": True,
                    "context_window_tokens": 1024,
                    "output_token_budget_short": 384,
                    "wp_id": "WP1-historie",
                    "retrieval": {"top_k": 10},
                },
            )

        events = [line for line in response.text.splitlines() if line.startswith("event: ")]
        self.assertEqual(events, ["event: error"])
        self.assertIn('"over_by_tokens"', response.text)
        self.assertNotIn("event: status", response.text)
        self.assertNotIn("event: sources", response.text)
        # No query rewrite, no retrieval, no summarisation, no answer.
        self.assertEqual(llm.calls, [])
        self.assertEqual(retriever.calls, [])


if __name__ == "__main__":
    unittest.main()
