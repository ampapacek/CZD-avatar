"""An in-memory LLM, so tests exercise a chat turn without a provider."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from app.llm.client import ANSWER, REASONING, LLMGeneration


class FakeStream:
    """Like the LLM stream: yields the parts, then carries the whole trace."""

    def __init__(self, parts, finish_reason: str | None = "stop", upstream_model: str | None = None) -> None:
        self.parts = list(parts)
        self.finish_reason = finish_reason
        self.upstream_model = upstream_model
        self.reasoning_text = "".join(text for kind, text in self.parts if kind == REASONING)

    def __iter__(self):
        return iter(self.parts)


class FakeLLM:
    """Answers what it was given and remembers what it was asked.

    ``answer`` is what the answering (streamed) call returns: a string, or a
    list of ``(kind, text)`` parts. ``utility_answer`` is what a call that is
    not streamed returns (the query rewrite, the conversation summary). An
    ``error`` is raised by every call.
    """

    model = "fake-model"

    def __init__(
        self,
        answer: str | list[tuple[str, str]] = "answer",
        *,
        utility_answer: str = "rewritten query",
        finish_reason: str | None = "stop",
        error: Exception | None = None,
    ) -> None:
        self.answer = answer
        self.utility_answer = utility_answer
        self.finish_reason = finish_reason
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def _record(self, streamed: bool, messages, model, api_key, base_url, reasoning) -> None:
        self.calls.append(
            {
                "streamed": streamed,
                "messages": messages,
                "model": model,
                "api_key": api_key,
                "base_url": base_url,
                "reasoning": reasoning,
            }
        )
        if self.error is not None:
            raise self.error

    def generate(self, messages, model=None, api_key=None, base_url=None, reasoning=None) -> LLMGeneration:
        self._record(False, messages, model, api_key, base_url, reasoning)
        return LLMGeneration(answer=self.utility_answer, model=model)

    def stream_generate(self, messages, model=None, api_key=None, base_url=None, reasoning=None) -> FakeStream:
        self._record(True, messages, model, api_key, base_url, reasoning)
        parts = [(ANSWER, self.answer)] if isinstance(self.answer, str) else self.answer
        return FakeStream(parts, self.finish_reason, upstream_model=model)

    @property
    def answer_calls(self) -> list[dict[str, Any]]:
        return [call for call in self.calls if call["streamed"]]

    @property
    def utility_calls(self) -> list[dict[str, Any]]:
        return [call for call in self.calls if not call["streamed"]]


@contextmanager
def fake_llm(llm: FakeLLM | None = None) -> Iterator[FakeLLM]:
    """Put a fake in place of the app's LLM client for the length of the block."""

    from app.api import deps

    llm = llm or FakeLLM()
    previous = deps.pipeline._llm
    deps.pipeline.llm = llm
    try:
        yield llm
    finally:
        deps.pipeline._llm = previous
