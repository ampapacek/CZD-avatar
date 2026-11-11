"""The query a follow-up message is searched with: the message rewritten into
a standalone query from the conversation so far."""

from __future__ import annotations

import logging
from contextlib import nullcontext

from app.analytics import bind_context, current_context
from app.chat.query_transforms import clean_transformed_query
from app.chat.token_budget import estimate_text_tokens
from app.llm.client import LLMClient

logger = logging.getLogger(__name__)


def rewrite_skip_reason(
    question: str,
    *,
    conversation_history: list[dict[str, str]] | None,
    enabled: bool,
    model: str | None,
    max_tokens: int,
    use_sources: bool = True,
) -> str | None:
    """Why the optional conversation query rewrite will not run; None when it will.

    First turns are already standalone. A later turn of ``max_tokens`` or more
    is treated as self-contained too: rewriting it duplicates a large input and
    can be slower than the answer call itself. Retrieval still runs with the
    original text when the rewrite is skipped.
    """

    clean_question = question.strip()
    # The rewrite only serves retrieval; with retrieval off ("Bez zdrojů" or
    # top_k=0) there is nothing to search.
    if not use_sources:
        return "no_sources"
    if not enabled:
        return "disabled"
    if not clean_question:
        return "empty_question"
    if not conversation_history:
        return "no_conversation_history"
    if estimate_text_tokens(clean_question, model) >= max_tokens:
        return "question_too_long"
    return None


def rewrite_query(
    llm: LLMClient,
    question: str,
    *,
    conversation_history: list[dict[str, str]] | None,
    conversation_summary: str | None,
    enabled: bool,
    model: str,
    api_key: str | None,
    base_url: str | None,
    max_tokens: int,
    use_sources: bool = True,
) -> str:
    """The standalone search query for the latest message of a conversation;
    the message itself when the rewrite is skipped or fails."""

    clean_question = question.strip()
    if rewrite_skip_reason(
        clean_question,
        conversation_history=conversation_history,
        enabled=enabled,
        model=model,
        max_tokens=max_tokens,
        use_sources=use_sources,
    ) is not None:
        return clean_question

    context_parts: list[str] = []
    clean_summary = (conversation_summary or "").strip()
    if clean_summary:
        context_parts.append(f"Shrnutí konverzace:\n{clean_summary}")

    recent_turns = []
    for turn in conversation_history[-8:]:
        role = turn.get("role")
        content = (turn.get("content") or "").strip()
        if role in {"user", "assistant"} and content:
            label = "Uživatel" if role == "user" else "Avatar"
            recent_turns.append(f"{label}: {content}")
    if recent_turns:
        context_parts.append("Nedávné zprávy:\n" + "\n".join(recent_turns))
    if not context_parts:
        return clean_question

    messages = [
        {
            "role": "system",
            "content": (
                "Rewrite the latest user message into one standalone search query for document retrieval. "
                "Use only the provided conversation context. Include relevant names, events, dates, places, "
                "and concepts only when they appear in the context or are directly referred to by the latest "
                "message. Do not answer the question. Do not add outside facts or assumptions. Keep the same "
                "language as the latest user message. Return only the query text. If the latest message is "
                "already standalone, return it unchanged."
            ),
        },
        {
            "role": "user",
            "content": "\n\n".join(context_parts) + f"\n\nNejnovější zpráva uživatele:\n{clean_question}",
        },
    ]
    try:
        context = current_context()
        manager = bind_context(context, purpose="query_rewrite") if context else nullcontext()
        with manager:
            generation = llm.generate(messages, model=model, api_key=api_key, base_url=base_url)
    except Exception as exc:
        logger.warning("Retrieval query rewrite failed: %s", exc)
        return clean_question

    rewritten = clean_transformed_query(generation.answer)
    if not rewritten:
        return clean_question
    return rewritten
