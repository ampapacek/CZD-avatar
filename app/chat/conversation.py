"""What of the conversation goes into a turn's prompt: the live tail, and a
rolling summary of what was folded out of it."""

from __future__ import annotations

import logging
from contextlib import nullcontext
from dataclasses import dataclass

from app.analytics import bind_context, current_context
from app.chat.token_budget import PromptBudgetConfig, conversation_history_tokens, truncate_text_to_token_limit
from app.llm.client import LLMClient
from app.models import ChatRequest

logger = logging.getLogger(__name__)


def is_follow_up(request: ChatRequest) -> bool:
    """Whether the question comes with earlier turns, or a summary of them."""

    return bool(request.conversation_history or (request.conversation_summary or "").strip())


@dataclass(frozen=True, slots=True)
class ConversationContext:
    """What one turn sends of the conversation, and what the client should drop.

    ``folded_message_count`` is how many of the uploaded messages were folded
    into ``summary`` on this turn. The client advances its own compaction marker
    by that many so it stops uploading them.
    """

    history: list[dict[str, str]]
    summary: str | None = None
    folded_message_count: int = 0
    warning: str | None = None


def resolve_conversation_context(
    llm: LLMClient,
    history: list[dict[str, str]],
    *,
    conversation_summary: str | None,
    model: str,
    length: str,
    budget_config: PromptBudgetConfig,
    api_key: str | None,
    base_url: str | None,
) -> ConversationContext:
    """Decide what of the conversation goes into this turn's prompt.

    The live tail is compacted only when it crosses the adaptive token
    trigger or the configured message-count trigger. Prompt packing pressure
    alone never invokes the summariser. After compaction, the immediately
    preceding complete turn is retained, followed by as many additional
    recent complete turns as fit the token-aware target and six-message cap.
    """

    clean_summary = (conversation_summary or "").strip() or None
    clean_history, to_fold, retained = _compaction_plan(
        history,
        model=model,
        length=length,
        budget_config=budget_config,
    )
    if not to_fold:
        return ConversationContext(history=clean_history, summary=clean_summary)

    try:
        summary = _summarize(
            llm,
            to_fold,
            previous_summary=clean_summary,
            model=model,
            target_tokens=budget_config.conversation_summary_target_tokens(length),
            api_key=api_key,
            base_url=base_url,
        )
    except Exception as exc:
        logger.warning("Conversation compression failed: %r", exc)
        # Compaction is an optimisation: on failure fall back to sending the
        # tail as it is rather than losing the turn.
        if clean_summary:
            return ConversationContext(
                history=clean_history,
                summary=clean_summary,
                warning=(
                    "Conversation compression failed; the previous compressed summary "
                    "was used instead."
                ),
            )
        return ConversationContext(
            history=clean_history,
            summary=None,
            warning="Conversation compression failed; raw recent history was used instead.",
        )

    return ConversationContext(
        history=retained,
        summary=summary,
        folded_message_count=len(to_fold),
    )


def conversation_compaction_needed(
    history: list[dict[str, str]],
    *,
    model: str,
    length: str,
    budget_config: PromptBudgetConfig,
) -> bool:
    """Whether resolving this live tail will make a summarisation call."""

    _, to_fold, _ = _compaction_plan(
        history,
        model=model,
        length=length,
        budget_config=budget_config,
    )
    return bool(to_fold)


def _compaction_plan(
    history: list[dict[str, str]],
    *,
    model: str,
    length: str,
    budget_config: PromptBudgetConfig,
) -> tuple[list[dict[str, str]], list[dict[str, str]], list[dict[str, str]]]:
    clean_history = [
        {"role": turn.get("role", ""), "content": turn.get("content") or ""}
        for turn in history
        if turn.get("role") in {"user", "assistant"} and (turn.get("content") or "").strip()
    ]
    history_tokens = conversation_history_tokens(clean_history, model)
    trigger_tokens = budget_config.effective_conversation_trigger_tokens(length)
    if (
        history_tokens <= trigger_tokens
        and len(clean_history) <= budget_config.conversation_summary_trigger_messages
    ):
        return clean_history, [], clean_history

    if len(clean_history) <= 2:
        # The latest complete turn is deliberately verbatim even when it is
        # unusually large; there is no older context that can be folded.
        return clean_history, [], clean_history

    max_keep = min(budget_config.conversation_recent_messages, 6, len(clean_history))
    target_tokens = min(trigger_tokens // 4, max(1, history_tokens // 2))
    keep_count = 2 if len(clean_history) >= 2 else 1
    while keep_count + 2 <= max_keep:
        candidate = clean_history[-(keep_count + 2) :]
        if conversation_history_tokens(candidate, model) > target_tokens:
            break
        keep_count += 2

    retained = clean_history[-keep_count:]
    to_fold = clean_history[:-keep_count]
    return clean_history, to_fold, retained


def _summarize(
    llm: LLMClient,
    messages_to_fold: list[dict[str, str]],
    *,
    previous_summary: str | None,
    model: str,
    target_tokens: int,
    api_key: str | None,
    base_url: str | None,
) -> str:
    """Fold `messages_to_fold` into `previous_summary` and return the result.

    Incremental on purpose: the model sees the summary so far plus only the
    turns being folded now, not the whole transcript. Cost stays flat as the
    conversation grows, and nothing already folded is re-read.
    """

    turns = []
    for turn in messages_to_fold:
        role = turn.get("role")
        content = (turn.get("content") or "").strip()
        if role in {"user", "assistant"} and content:
            label = "Uživatel" if role == "user" else "Avatar"
            turns.append(f"{label}: {content}")
    sections = []
    if previous_summary:
        sections.append(f"Dosavadní shrnutí:\n{previous_summary}")
    sections.append("Nové zprávy k zahrnutí:\n" + "\n\n".join(turns))
    messages = [
        {
            "role": "system",
            "content": (
                "Compress the conversation for a RAG assistant. Rewrite the previous summary and the "
                "new messages into one coherent replacement summary. Do not append a new section to "
                "the previous summary. Remove repetition and outdated details, consolidate overlapping "
                "information, and keep everything from the previous summary that is still relevant. "
                "Preserve user preferences, unresolved references, named entities, constraints, and "
                "commitments from previous answers. Do not invent facts. Write a concise Czech summary "
                "unless the conversation is clearly in another language. Put the newest and most "
                "important information first so it survives the hard output limit. "
                f"Keep the merged summary below approximately {target_tokens} tokens."
            ),
        },
        {
            "role": "user",
            "content": "\n\n".join(sections),
        },
    ]
    context = current_context()
    manager = bind_context(context, purpose="conversation_summary") if context else nullcontext()
    with manager:
        generation = llm.generate(messages, model=model, api_key=api_key, base_url=base_url)
    return truncate_text_to_token_limit(generation.answer, target_tokens, model)
