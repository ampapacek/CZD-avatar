"""One chat turn as a stream of events.

``run_turn`` is what is shared around any way of answering: resolving the LLM,
the answer cache, the daily quota, the policy checks, analytics and turning a
failure into an ``error`` event. How the sources and the answer are produced is
one replaceable function, the answer strategy; ``answer_with_retrieval`` is the
only one today.

Consumers (the SSE serializer of /chat/stream, cache warming, ``collect_turn``
for /chat and the scripts) read the events and need to know nothing about how
they were produced. A strategy may send
``status`` any number of times with any phase name, and is not required to do
exactly one retrieval followed by one generation.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Iterator
from contextlib import closing
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException

from app.analytics import (
    AnalyticsContext,
    AnalyticsWriter,
    bind_context,
    endpoint_host,
    estimated_tokens,
    ms,
    text_lengths,
)
from app.analytics import error_code as analytics_error_code
from app.chat import answer_cache
from app.chat.analytics_fields import key_source as turn_key_source
from app.chat.analytics_fields import recorded_provider
from app.chat.answer_cache import AnswerCache, replay_pieces
from app.chat.answer_cleanup import strip_model_source_list
from app.chat.conversation import conversation_compaction_needed, is_follow_up, resolve_conversation_context
from app.chat.errors import public_error
from app.chat.query_transforms import clean_transformed_query
from app.chat.request import output_budget_length, resolve_chat_placeholders, resolve_retrieval, retrieval_enabled
from app.chat.retrieval_query import rewrite_query, rewrite_skip_reason
from app.chat.token_budget import PromptBudgetConfig, PromptBudgetError, prepare_prompt_budget
from app.config import Settings
from app.llm.client import IDLE as LLM_IDLE
from app.llm.client import REASONING as LLM_REASONING
from app.models import ChatRequest
from app.retrieval.base import RetrievalParams
from app.retrieval.pipeline import RAGPipeline
from app.retrieval.resolve import ResolvedRetrieval

logger = logging.getLogger(__name__)

# Event kinds. The payload of each is what /chat/stream sends for it.
STATUS = "status"
PRELIMINARY_SOURCES = "preliminary_sources"
RERANK_PROGRESS = "rerank_progress"
SOURCES = "sources"
REASONING = "reasoning"
TOKEN = "token"
#: Nothing new from the model. A stream writes it as an SSE comment, which
#: also keeps proxies from closing a connection that is quiet while the model
#: thinks; every other consumer skips it.
KEEPALIVE = "keepalive"
DONE = "done"
ERROR = "error"


@dataclass(frozen=True, slots=True)
class TurnEvent:
    kind: str
    payload: dict[str, object]
    # Only on ``error``: the status a response that is not streamed answers
    # with. It is not part of the payload, so a stream never sends it.
    http_status: int | None = None


@dataclass(frozen=True, slots=True)
class ResolvedLLM:
    provider: str
    model: str
    api_key: str | None
    base_url: str | None

    @property
    def recorded_provider(self) -> str:
        return recorded_provider(self.provider, self.base_url)


@dataclass(frozen=True, slots=True)
class TurnDeps:
    """What a turn needs from the application."""

    settings: Settings
    pipeline: RAGPipeline
    analytics: AnalyticsWriter
    resolve_llm: Callable[[ChatRequest], tuple[str, str, str | None, str | None]]
    # (wp_id, collection, provider, base_url); raises when not allowed.
    enforce_collection_policy: Callable[[str | None, str, str, str | None], None]
    # (model, provider, effort) -> request fragment for the answering call.
    reasoning_payload: Callable[[str | None, str | None, str | None], dict[str, object]]
    # The answer cache, or None when it is switched off.
    answer_cache: Callable[[], AnswerCache | None]
    # Counts one request against the daily limit; returns the quota headers.
    count_request: Callable[[], dict[str, str]]
    # Pause between the pieces of a replayed answer.
    replay_sleep: Callable[[float], None]


@dataclass(frozen=True, slots=True)
class AnswerContext:
    """What an answer strategy works with."""

    request: ChatRequest
    llm: ResolvedLLM
    key_source: str
    use_sources: bool
    # None when the request does not retrieve.
    retrieval: ResolvedRetrieval | None
    placeholder_defs: dict[str, Any]
    selections: dict[str, str]
    length: str
    settings: Settings
    pipeline: RAGPipeline
    reasoning_payload: Callable[[str | None, str | None, str | None], dict[str, object]]
    analytics_context: AnalyticsContext
    started: float


@dataclass(slots=True)
class AnswerProgress:
    """Filled in by the strategy as it goes, so that analytics can report how
    far a turn got when it fails or the client goes away."""

    retrieval_ms: int | None = None
    rerank_ms: int | None = None
    prompt_prepare_ms: int | None = None
    preliminary_ms: int | None = None
    final_sources_ms: int | None = None
    ttft_ms: int | None = None
    token_stream_ms: int | None = None
    answer: str = ""


AnswerStrategy = Callable[[AnswerContext, AnswerProgress], Iterator[TurnEvent]]


def answer_with_retrieval(ctx: AnswerContext, progress: AnswerProgress) -> Iterator[TurnEvent]:
    """Rewrite the query, retrieve, rerank, fit the prompt into the token
    budget and generate. Ends with ``done``, whose payload is the response."""

    request = ctx.request
    pipeline = ctx.pipeline
    llm = ctx.llm
    use_sources = ctx.use_sources
    budget_config = PromptBudgetConfig.from_settings(
        ctx.settings,
        context_window_tokens=request.context_window_tokens,
        output_token_budget_short=request.output_token_budget_short,
        output_token_budget_medium=request.output_token_budget_medium,
        output_token_budget_long=request.output_token_budget_long,
        min_prompt_chunks=request.min_prompt_chunks,
        token_budget_safety_margin=request.token_budget_safety_margin,
        conversation_summary_trigger_tokens=request.conversation_summary_trigger_tokens,
    )
    prompt = {
        "length": ctx.length,
        "model": llm.model,
        "config": budget_config,
        "placeholder_defs": ctx.placeholder_defs,
        "selections": ctx.selections,
        "system_prompt": request.system_prompt,
        "user_prompt_template": request.user_prompt_template,
    }
    # Reject a current prompt that cannot fit before doing any remote work.
    # The conversation is left out: it may still fit once it is compacted, and
    # the complete prompt is checked again below. When the answer is to use a
    # query that is yet to be rewritten, there is nothing to check yet.
    preflight_question = (
        request.retrieval_query
        if request.use_retrieval_query_for_answer and request.retrieval_query is not None
        else request.question
    )
    if not request.use_retrieval_query_for_answer or request.retrieval_query is not None:
        prepare_prompt_budget(
            question=preflight_question,
            retrieved_chunks=[],
            conversation_history=[],
            conversation_summary=None,
            **prompt,
        )
    if request.retrieval_query is None:
        rewrite = {
            "conversation_history": request.conversation_history,
            "enabled": request.rewrite_query_for_retrieval,
            "model": llm.model,
            "max_tokens": ctx.settings.conversation_query_rewrite_max_tokens,
            "use_sources": use_sources,
        }
        rewrite_skip = rewrite_skip_reason(request.question, **rewrite)
        rewrite_attempted = rewrite_skip is None
        if rewrite_attempted:
            yield TurnEvent(STATUS, {"phase": "query_rewrite"})
        with bind_context(ctx.analytics_context, provider=llm.recorded_provider, key_source=ctx.key_source, purpose="query_rewrite"):
            retrieval_query = rewrite_query(
                pipeline.llm,
                request.question,
                conversation_summary=request.conversation_summary,
                api_key=llm.api_key,
                base_url=llm.base_url,
                **rewrite,
            )
        if use_sources:
            yield TurnEvent(STATUS, {"phase": "retrieval"})
    else:
        rewrite_attempted = False
        rewrite_skip = None
        retrieval_query = clean_transformed_query(request.retrieval_query)
        if not retrieval_query:
            raise HTTPException(status_code=400, detail="Vyhledávací dotaz nesmí být prázdný.")
    answer_question = retrieval_query if request.use_retrieval_query_for_answer else request.question
    # What every sources payload and the response say about the question.
    question_fields = {
        "original_question": request.question,
        "retrieval_query": retrieval_query,
        "answer_question": answer_question,
        "retrieval_query_was_rewritten": retrieval_query != request.question,
        "retrieval_query_rewrite_attempted": rewrite_attempted,
        "retrieval_query_rewrite_skip_reason": rewrite_skip,
    }
    retrieval_started = time.perf_counter()
    retrieval = ctx.retrieval.params() if use_sources and ctx.retrieval is not None else RetrievalParams(top_k=0)
    candidates = pipeline.retrieve_candidates(retrieval_query, retrieval)
    progress.retrieval_ms = ms(time.perf_counter() - retrieval_started)
    baseline_payload = [chunk.as_chunk() for chunk in candidates.baseline]
    # When reranking is active, show the first-stage hits immediately so the
    # user is not staring at an empty panel while the cross-encoder runs;
    # the final "sources" event below replaces them with the reranked order.
    if candidates.rerank_active and candidates.baseline:
        progress.preliminary_ms = ms(time.perf_counter() - ctx.started)
        yield TurnEvent(
            PRELIMINARY_SOURCES,
            {
                "question": request.question,
                **question_fields,
                "retrieved_chunks": baseline_payload,
                "sources": [chunk.as_source() for chunk in candidates.baseline],
            },
        )
    retrieved: list = []
    rerank_seconds = 0.0
    for event in pipeline.apply_rerank_iter(retrieval_query, candidates):
        kind = event[0]
        if kind == "eta":
            # Up-front estimate from past runs; None on the first ever run.
            yield TurnEvent(RERANK_PROGRESS, {"done": 0, "total": 0, "eta_seconds": event[1]})
        elif kind == "progress":
            _, done, total, elapsed = event
            # Refine the ETA per batch from observed per-pair cost.
            eta = round(elapsed / done * (total - done), 2) if done else None
            yield TurnEvent(
                RERANK_PROGRESS,
                {"done": done, "total": total, "elapsed": round(elapsed, 3), "eta_seconds": eta},
            )
        else:  # "result"
            retrieved, rerank_seconds = event[1], event[2]
    progress.rerank_ms = ms(rerank_seconds) if candidates.rerank_active else None
    prompt_started = time.perf_counter()
    if conversation_compaction_needed(
        request.conversation_history,
        model=llm.model,
        length=ctx.length,
        budget_config=budget_config,
    ):
        yield TurnEvent(STATUS, {"phase": "conversation_compaction"})
    with bind_context(ctx.analytics_context, provider=llm.recorded_provider, key_source=ctx.key_source, purpose="conversation_summary"):
        conversation = resolve_conversation_context(
            pipeline.llm,
            request.conversation_history,
            conversation_summary=request.conversation_summary,
            model=llm.model,
            length=ctx.length,
            budget_config=budget_config,
            api_key=llm.api_key,
            base_url=llm.base_url,
        )
    budget = prepare_prompt_budget(
        question=answer_question,
        retrieved_chunks=retrieved,
        conversation_history=conversation.history,
        conversation_summary=conversation.summary,
        **prompt,
    )
    if conversation.warning:
        budget.warnings.append(conversation.warning)
    budget.conversation_summary_used = bool(conversation.summary)
    progress.prompt_prepare_ms = ms(time.perf_counter() - prompt_started)
    progress.final_sources_ms = ms(time.perf_counter() - ctx.started)
    yield TurnEvent(
        SOURCES,
        {
            "question": request.question,
            **question_fields,
            "retrieved_chunks": [chunk.as_chunk() for chunk in budget.used_chunks],
            "used_chunks": [chunk.as_chunk() for chunk in budget.used_chunks],
            "omitted_chunks": [chunk.as_chunk() for chunk in budget.omitted_chunks],
            "baseline_chunks": baseline_payload,
            "sources": [chunk.as_source() for chunk in budget.used_chunks],
            "token_budget": budget.metadata(),
            "chunk_budget_warnings": budget.warnings,
            "conversation_summary": conversation.summary,
            "conversation_folded_message_count": conversation.folded_message_count,
        },
    )
    generation_started = time.perf_counter()
    first_token_at = None
    with bind_context(ctx.analytics_context, provider=llm.recorded_provider, key_source=ctx.key_source, purpose="answer"):
        stream = pipeline.llm.stream_generate(
            budget.messages,
            model=llm.model,
            api_key=llm.api_key,
            base_url=llm.base_url,
            reasoning=ctx.reasoning_payload(llm.model, llm.provider, request.reasoning_effort),
        )
    # Starlette advances sync response iterators in a worker thread and
    # may resume each yield in a different copied Context.  The stream
    # captures the analytics context above, so do not keep a ContextVar
    # token open while yielding events.
    for kind, text in stream:
        if kind == LLM_IDLE:
            # Pausing here is what lets a cancel close the upstream stream
            # while the provider sends only keep-alive lines.
            yield TurnEvent(KEEPALIVE, {})
            continue
        if kind == LLM_REASONING:
            # A separate event, so the trace can be shown as it is
            # written without ever being mistaken for the answer. Note
            # that it deliberately does not start the TTFT clock: a
            # reasoning model sends its whole trace first, and counting
            # that as "time to first token" would report a model as
            # faster the longer it thinks.
            yield TurnEvent(REASONING, {"text": text})
            continue
        if first_token_at is None and text:
            first_token_at = time.perf_counter()
            progress.ttft_ms = ms(first_token_at - generation_started)
        progress.answer += text
        yield TurnEvent(TOKEN, {"text": text})

    generation_seconds = time.perf_counter() - generation_started
    # Tokens went out raw so the client could render them as they
    # arrived; the stored/replayed answer is the cleaned one.
    answer = progress.answer = strip_model_source_list(progress.answer)
    # The whole trace, for history and for a client that missed the
    # deltas (a reconnect, or one that does not handle the event).
    reasoning_text = (getattr(stream, "reasoning_text", "") or "").strip()
    if first_token_at is not None:
        progress.token_stream_ms = ms(time.perf_counter() - first_token_at)
    elapsed = time.perf_counter() - ctx.started
    upstream_model = getattr(stream, "upstream_model", None) or llm.model
    # A stream that ends without "stop" was cut (a token or context
    # limit at the provider): shown with a warning, but never cached.
    finish_reason = getattr(stream, "finish_reason", "stop")
    warnings = list(budget.warnings)
    if finish_reason != "stop":
        warnings.append(answer_cache.truncated_answer_warning(finish_reason))
    logger.info(
        "Streamed answer length=%s model=%s response_time=%.2fs rerank=%.2fs generation=%.2fs answer_chars=%s finish_reason=%s",
        ctx.length,
        llm.model,
        elapsed,
        rerank_seconds,
        generation_seconds,
        len(answer),
        finish_reason,
    )
    yield TurnEvent(
        DONE,
        {
            "answer": answer,
            "reasoning": reasoning_text,
            **question_fields,
            "sources": [chunk.as_source() for chunk in budget.used_chunks],
            "retrieved_chunks": [chunk.as_chunk() for chunk in budget.used_chunks],
            "used_chunks": [chunk.as_chunk() for chunk in budget.used_chunks],
            "omitted_chunks": [chunk.as_chunk() for chunk in budget.omitted_chunks],
            "baseline_chunks": baseline_payload,
            "token_budget": budget.metadata(),
            "chunk_budget_warnings": warnings,
            "conversation_summary": conversation.summary,
            "conversation_folded_message_count": conversation.folded_message_count,
            "model": llm.model,
            "upstream_model": upstream_model,
            "response_time_seconds": round(elapsed, 3),
            "rerank_time_seconds": round(rerank_seconds, 3) if candidates.rerank_active else None,
            "generation_time_seconds": round(generation_seconds, 3),
            "finish_reason": finish_reason,
        },
    )


def run_turn(
    request: ChatRequest,
    *,
    deps: TurnDeps,
    analytics_context: AnalyticsContext,
    fields: dict[str, object],
    store_in_cache: bool,
    streamed: bool = True,
    answer: AnswerStrategy = answer_with_retrieval,
) -> tuple[Iterator[TurnEvent], dict[str, str]]:
    """The events of one turn and the quota headers of its response.

    ``fields`` are the request's analytics fields. ``store_in_cache`` is False
    when a finished answer must not be stored (a cached one may still be
    replayed). ``streamed`` is False when the caller collects the events into
    one response (``collect_turn``): a cached answer is then replayed without
    pauses, and analytics records the status that response has. A request over
    the daily limit raises instead of producing events.
    """

    settings = deps.settings
    placeholder_defs, selections = resolve_chat_placeholders(request, settings.placeholders_path)
    length = output_budget_length(placeholder_defs, selections)
    use_sources = retrieval_enabled(request)
    initial_fields = {**fields, "cache_hit": False, "is_follow_up": is_follow_up(request)}
    # Resolved before the stream starts, for the cache key; a refused retriever
    # or a bad option is reported from inside the stream. Without sources the
    # retrieval settings do not matter.
    retrieval: ResolvedRetrieval | None = None
    retrieval_error: HTTPException | None = None
    if use_sources:
        try:
            retrieval = resolve_retrieval(request, deps.pipeline)
        except HTTPException as exc:
            retrieval_error = exc
    # Resolved before the stream starts, because the cache key needs the
    # resolved model; an error is reported from inside the stream.
    llm: ResolvedLLM | None = None
    resolve_error: HTTPException | None = None
    try:
        llm = ResolvedLLM(*deps.resolve_llm(request))
    except HTTPException as exc:
        resolve_error = exc
    cache = (
        deps.answer_cache()
        if llm is not None and retrieval_error is None and answer_cache.is_cacheable(request)
        else None
    )
    cache_input: dict[str, object] | None = None
    cache_key: str | None = None
    cached: dict[str, object] | None = None
    if cache is not None:
        cache_input = answer_cache.chat_key_input(
            request,
            placeholder_defs,
            selections,
            length,
            llm.provider,
            llm.model,
            llm.base_url,
            settings=settings,
            retrieval=retrieval,
        )
        cache_key = answer_cache.cache_key(cache_input)
        if not request.bypass_cache:
            cached = answer_cache.cached_answer(cache, cache_key)
    # Only an answer that costs an LLM call counts against the daily limit.
    quota_headers = {} if cached is not None else deps.count_request()

    def enforce_policy() -> None:
        if retrieval_error is not None:
            raise retrieval_error
        deps.enforce_collection_policy(
            request.wp_id,
            (retrieval.collection if retrieval is not None else None) or "",
            llm.provider,
            llm.base_url,
        )

    def resolved_fields() -> dict[str, object]:
        return {
            "provider": llm.recorded_provider,
            "requested_model": llm.model,
            "endpoint_host": endpoint_host(llm.base_url),
            "key_source": turn_key_source(request, llm.api_key),
        }

    def report(
        started: float, turn_fields: dict[str, object], status: str, *, http_status: int = 200, **more: object
    ) -> None:
        elapsed = ms(time.perf_counter() - started)
        if status == "cancelled":
            logger.info(
                "Chat cancelled by the client provider=%s model=%s after=%sms answer_chars=%s",
                turn_fields.get("provider"), turn_fields.get("requested_model"), elapsed,
                more.get("answer_chars", 0),
            )
        deps.analytics.event(
            "turn", analytics_context, **turn_fields, status=status, duration_ms=elapsed, total_ms=elapsed,
            # A stream has already answered 200 by the time a turn fails.
            http_status=200 if streamed else http_status, **more,
        )

    def replay() -> Iterator[TurnEvent]:
        started = time.perf_counter()
        turn_fields = {
            **initial_fields,
            **resolved_fields(),
            "upstream_model": cached.get("upstream_model"),
            "cache_hit": True,
        }
        answer_text = str(cached.get("answer") or "")
        # What generating the replayed answer sent to the model.
        input_tokens = {
            "estimated_total_input_tokens": (cached.get("token_budget") or {}).get("estimated_total_input_tokens")
        }
        try:
            # The policy may have changed since the answer was stored.
            enforce_policy()
            sources = {name: cached.get(name) for name in answer_cache.CACHED_SOURCES_FIELDS}
            yield TurnEvent(
                SOURCES,
                {
                    "question": request.question,
                    **sources,
                    "retrieved_chunks": cached.get("used_chunks"),
                    "cache_hit": True,
                    "cache_key": cache_key,
                },
            )
            if cached.get("reasoning"):
                yield TurnEvent(REASONING, {"text": cached["reasoning"]})
            # Streamed at a steady pace rather than all at once, so it reads
            # like (and an avatar can speak it like) a generated answer.
            pieces, pause = replay_pieces(answer_text)
            for index, piece in enumerate(pieces):
                if index and streamed:
                    deps.replay_sleep(pause)
                yield TurnEvent(TOKEN, {"text": piece})
            yield TurnEvent(
                DONE,
                {
                    **cached,
                    "retrieved_chunks": cached.get("used_chunks"),
                    "response_time_seconds": round(time.perf_counter() - started, 3),
                    "rerank_time_seconds": None,
                    "generation_time_seconds": None,
                    "cache_hit": True,
                    "cache_key": cache_key,
                },
            )
            report(
                started, turn_fields, "ok", error_code=None,
                **text_lengths(answer_text, "answer"), answer_tokens_estimated=estimated_tokens(answer_text),
                **input_tokens,
            )
        except HTTPException as exc:
            logger.info("Chat rejected: %s", exc.detail)
            yield TurnEvent(ERROR, {"detail": exc.detail}, exc.status_code)
            report(
                started, turn_fields, "error",
                http_status=exc.status_code, error_code=analytics_error_code(exc, exc.status_code),
            )
        except GeneratorExit:
            report(started, turn_fields, "cancelled", error_code="client_cancelled", **input_tokens)
            raise

    def generate() -> Iterator[TurnEvent]:
        started = time.perf_counter()
        turn_fields = dict(initial_fields)
        progress = AnswerProgress()

        def stage_timings() -> dict[str, object]:
            return {
                "retrieval_ms": progress.retrieval_ms,
                "rerank_ms": progress.rerank_ms,
                "prompt_prepare_ms": progress.prompt_prepare_ms,
            }

        def answer_so_far() -> dict[str, object]:
            return {
                **text_lengths(progress.answer, "answer"),
                "answer_tokens_estimated": estimated_tokens(progress.answer),
            }

        try:
            if resolve_error is not None:
                raise resolve_error
            turn_fields.update(resolved_fields())
            # With retrieval off no collection content reaches the provider,
            # so the per-WP provider restriction does not apply.
            if use_sources:
                enforce_policy()
            ctx = AnswerContext(
                request=request,
                llm=llm,
                key_source=str(turn_fields["key_source"]),
                use_sources=use_sources,
                retrieval=retrieval,
                placeholder_defs=placeholder_defs,
                selections=selections,
                length=length,
                settings=settings,
                pipeline=deps.pipeline,
                reasoning_payload=deps.reasoning_payload,
                analytics_context=analytics_context,
                started=started,
            )
            response: dict[str, object] | None = None
            with closing(answer(ctx, progress)) as events:
                for event in events:
                    if event.kind == SOURCES:
                        yield TurnEvent(SOURCES, {**event.payload, "cache_hit": False, "cache_key": cache_key})
                    elif event.kind == DONE:
                        response = {**event.payload, "cache_hit": False, "cache_key": cache_key}
                    else:
                        yield event
            if response is None:
                raise RuntimeError("The answer strategy ended without a response.")
            answer_text = str(response["answer"])
            finish_reason = response["finish_reason"]
            # Only a finished answer: an aborted or failed stream never gets here.
            # Stored before "done", so the entry exists once a client sees it
            # (scripts/warm_cache.py pins it then).
            if cache_key is not None and store_in_cache and answer_text.strip() and finish_reason == "stop":
                answer_cache.store_answer(cache, cache_key, cache_input, response, request)
            yield TurnEvent(DONE, response)
            report(
                started,
                {
                    **turn_fields,
                    "upstream_model": response["upstream_model"],
                    "retrieval_query_was_rewritten": response["retrieval_query_was_rewritten"],
                    "retrieval_query_rewrite_attempted": response["retrieval_query_rewrite_attempted"],
                    "retrieval_query_rewrite_skip_reason": response["retrieval_query_rewrite_skip_reason"],
                },
                "ok",
                **stage_timings(),
                time_to_first_token_ms=progress.ttft_ms,
                token_stream_ms=progress.token_stream_ms,
                generation_ms=None,
                time_to_preliminary_sources_ms=progress.preliminary_ms,
                time_to_final_sources_ms=progress.final_sources_ms,
                error_code=None,
                **answer_so_far(),
                warning_count=len(response["chunk_budget_warnings"]),
                finish_reason=finish_reason,
                **response["token_budget"],
            )
        except PromptBudgetError as exc:
            logger.info("Chat rejected by token budget: %s", exc)
            yield TurnEvent(ERROR, {"detail": exc.to_payload()}, 400)
            report(
                started, turn_fields, "error",
                http_status=400, **stage_timings(), error_code="token_budget",
            )
        except HTTPException as exc:
            logger.info("Chat rejected: %s", exc.detail)
            yield TurnEvent(ERROR, {"detail": exc.detail}, exc.status_code)
            report(
                started, turn_fields, "error",
                http_status=exc.status_code, **stage_timings(),
                time_to_first_token_ms=progress.ttft_ms, token_stream_ms=progress.token_stream_ms,
                error_code=analytics_error_code(exc, exc.status_code), **answer_so_far(),
            )
        except GeneratorExit:
            report(
                started, turn_fields, "cancelled",
                **stage_timings(),
                time_to_first_token_ms=progress.ttft_ms, token_stream_ms=progress.token_stream_ms,
                error_code="client_cancelled", **answer_so_far(),
            )
            raise
        except Exception as exc:
            logger.exception("Chat failed")
            yield TurnEvent(ERROR, {"detail": public_error(exc, context="Chat")}, 500)
            report(
                started, turn_fields, "error",
                http_status=500, **stage_timings(),
                time_to_first_token_ms=progress.ttft_ms, token_stream_ms=progress.token_stream_ms,
                error_code=analytics_error_code(exc), **answer_so_far(),
            )

    return (replay() if cached is not None else generate()), quota_headers


def collect_turn(events: Iterator[TurnEvent]) -> dict[str, object]:
    """Read a turn to its end and return its response, the ``done`` payload.

    For a caller that answers at once instead of streaming. A turn that ends
    with ``error`` raises it as an ``HTTPException``.
    """

    response: dict[str, object] | None = None
    error: TurnEvent | None = None
    # Read to the end even after the last event of interest: the turn writes
    # its analytics record once that event has been taken.
    with closing(events):
        for event in events:
            if event.kind == DONE:
                response = event.payload
            elif event.kind == ERROR:
                error = event
    if error is not None:
        raise HTTPException(status_code=error.http_status or 500, detail=error.payload["detail"])
    if response is None:
        raise RuntimeError("The turn ended without a response.")
    return response
