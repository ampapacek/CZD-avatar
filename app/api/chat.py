"""`/chat` and `/chat/stream`: one chat turn, collected or as SSE."""

from __future__ import annotations

import logging
import time
from collections.abc import Iterator
from contextlib import closing

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import StreamingResponse

from app.analytics import CACHE_WARMING_HEADER, request_context
from app.api import deps
from app.api.streaming import iterate_and_close
from app.auth import count_request, history_storage_off
from app.chat import answer_cache
from app.chat.answer_cache import cache_key as answer_cache_key
from app.chat.answer_cache import is_cacheable as answer_is_cacheable
from app.chat.request import output_budget_length, resolve_chat_placeholders, resolve_retrieval, retrieval_enabled
from app.chat.turn import KEEPALIVE, TurnDeps, TurnEvent, collect_turn, run_turn
from app.models import ChatRequest, ChatResponse

logger = logging.getLogger(__name__)

router = APIRouter()


# Stands in for the HTTP request of a warming turn; analytics tells it by the header.
WARM_HTTP_REQUEST = Request(
    {"type": "http", "method": "POST", "path": "/chat/stream", "headers": [(CACHE_WARMING_HEADER.encode(), b"1")]}
)
# Stands in for the HTTP request of a turn answered in-process (scripts).
LOCAL_HTTP_REQUEST = Request({"type": "http", "method": "POST", "path": "/chat", "headers": []})


def _retrieval_enabled(request: ChatRequest) -> bool:
    return retrieval_enabled(request)


@router.post("/chat", response_model=ChatResponse)
def chat(request: ChatRequest, http_request: Request, http_response: Response) -> dict[str, object]:
    response, quota_headers = answer_chat(request, http_request)
    http_response.headers.update(quota_headers)
    return response


def answer_chat(request: ChatRequest, http_request: Request | None = None) -> tuple[dict[str, object], dict[str, str]]:
    """The whole answer of one turn at once, and its quota headers: /chat, and
    the scripts that answer in-process (they pass no HTTP request). A failed
    turn raises ``HTTPException``."""

    events, quota_headers = _turn_events(request, http_request or LOCAL_HTTP_REQUEST, mode="blocking")
    return collect_turn(events), quota_headers


# Pause between the pieces of a replayed answer; tests replace it.
_replay_sleep = time.sleep


def chat_cache_key(request: ChatRequest) -> str | None:
    """The key /chat/stream would store this request's answer under; None when
    the answer is not cached or the model cannot be resolved."""

    if not answer_is_cacheable(request):
        return None
    try:
        provider, model, _, base_url = deps.resolve_llm_request(request)
        retrieval = resolve_retrieval(request, deps.pipeline) if _retrieval_enabled(request) else None
    except HTTPException:
        return None
    placeholder_defs, selections = resolve_chat_placeholders(request, deps.settings.placeholders_path)
    length = output_budget_length(placeholder_defs, selections)
    return answer_cache_key(
        answer_cache.chat_key_input(
            request,
            placeholder_defs,
            selections,
            length,
            provider,
            model,
            base_url,
            settings=deps.settings,
            retrieval=retrieval,
        )
    )


@router.post("/chat/stream")
def chat_stream(request: ChatRequest, http_request: Request) -> StreamingResponse:
    events, quota_headers = chat_events(request, http_request)
    return StreamingResponse(
        iterate_and_close(events),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            **quota_headers,
        },
    )


def _turn_deps() -> TurnDeps:
    """What a chat turn uses from this module, as it is now."""

    return TurnDeps(
        settings=deps.settings,
        pipeline=deps.pipeline,
        analytics=deps.analytics,
        resolve_llm=deps.resolve_llm_request,
        enforce_collection_policy=deps.enforce_collection_policy,
        reasoning_payload=deps.reasoning_payload,
        answer_cache=deps.get_answer_cache,
        count_request=count_request,
        replay_sleep=lambda seconds: _replay_sleep(seconds),
    )


def _turn_events(
    request: ChatRequest, http_request: Request, *, mode: str
) -> tuple[Iterator[TurnEvent], dict[str, str]]:
    """One turn for this request: its events and its quota headers. ``mode``
    is "streaming" or "blocking". A request over the daily limit raises."""

    return run_turn(
        request,
        deps=_turn_deps(),
        analytics_context=request_context(http_request, deps.settings.analytics_instance_id),
        fields=deps.turn_fields(
            request,
            operation="chat",
            mode=mode,
            provider=request.llm_provider,
            requested_model=request.model,
            base_url=request.llm_base_url,
            key_source="browser" if request.llm_api_key and request.llm_api_key.strip() else "none",
        ),
        # "Neukládat": a cached answer may still be replayed, but nothing is stored.
        # Warming always stores: that is its whole point, whatever the admin chose.
        store_in_cache=http_request is WARM_HTTP_REQUEST or not history_storage_off(),
        streamed=mode == "streaming",
    )


def chat_events(request: ChatRequest, http_request: Request) -> tuple[Iterator[str], dict[str, str]]:
    """The SSE events of /chat/stream and its quota headers; warming the
    cache consumes them in-process."""

    events, quota_headers = _turn_events(request, http_request, mode="streaming")
    return _sse_stream(events), quota_headers


def _sse_stream(events: Iterator[TurnEvent]) -> Iterator[str]:
    # Closing this stream (the client went away) must reach the turn, which
    # then records the turn as cancelled.
    with closing(events):
        for event in events:
            if event.kind == KEEPALIVE:
                yield ": keepalive\n\n"
            else:
                yield deps.sse_event(event.kind, event.payload)
