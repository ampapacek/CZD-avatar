"""`/retrieve` and `/retrieve/stream`."""

from __future__ import annotations

import logging
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.analytics import error_code as analytics_error_code
from app.analytics import ms, request_context
from app.api import deps
from app.api.streaming import iterate_and_close
from app.chat.errors import public_error
from app.chat.request import resolve_retrieval
from app.models import RetrieveRequest, RetrieveResponse

logger = logging.getLogger(__name__)

router = APIRouter()


@router.post("/retrieve", response_model=RetrieveResponse)
def retrieve(request: RetrieveRequest, http_request: Request) -> RetrieveResponse:
    started = time.perf_counter()
    context = request_context(http_request, deps.settings.analytics_instance_id)
    fields = deps.turn_fields(request, operation="retrieve_only", mode="blocking")
    try:
        # No mSearch provider gate here: retrieve-only returns chunks to the
        # browser and never sends them to an LLM. The gate exists solely to keep
        # gated (e.g. WP2) content from reaching a provider outside AI Ufal, so
        # the selected provider is irrelevant for retrieval and must not cause a
        # spurious accept/reject based on the server's default provider.
        retrieval = resolve_retrieval(request, deps.pipeline.reranker_config)
        retrieval_query = (
            request.retrieval_query.strip()
            if request.retrieval_query is not None
            else request.question
        )
        if not retrieval_query:
            raise HTTPException(status_code=400, detail="Vyhledávací dotaz nesmí být prázdný.")
        retrieval_timings: dict[str, float | None] = {}
        chunks, baseline_chunks = deps.pipeline.retrieve_with_baseline(
            retrieval_query,
            retrieval.params(),
            timings=retrieval_timings,
        )
        retrieval_ms = ms(retrieval_timings.get("retrieval_seconds") or 0.0)
        rerank_ms = ms(retrieval_timings["rerank_seconds"]) if retrieval_timings.get("rerank_seconds") is not None else None
    except HTTPException as exc:
        deps.analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), http_status=exc.status_code, error_code=analytics_error_code(exc, exc.status_code))
        # Intended 4xx from policy enforcement must keep its status, not become 500.
        raise
    except Exception as exc:
        deps.analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), http_status=500, error_code="retrieval_error")
        raise HTTPException(status_code=500, detail=public_error(exc, context="Retrieve")) from exc
    deps.analytics.event("turn", context, **fields, status="ok", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms, http_status=200, error_code=None)
    return RetrieveResponse(
        question=request.question,
        original_question=request.question,
        retrieval_query=retrieval_query,
        retrieved_chunks=[chunk.as_chunk() for chunk in chunks],
        baseline_chunks=[chunk.as_chunk() for chunk in baseline_chunks],
    )


@router.post("/retrieve/stream")
def retrieve_stream(request: RetrieveRequest, http_request: Request) -> StreamingResponse:
    context = request_context(http_request, deps.settings.analytics_instance_id)
    fields = deps.turn_fields(request, operation="retrieve_only", mode="streaming")

    def event_stream():
        started = time.perf_counter()
        retrieval_ms = None
        rerank_ms = None
        preliminary_ms = None
        final_sources_ms = None
        try:
            # No mSearch provider gate here for the same reason as /retrieve:
            # retrieve-only never sends chunks to an LLM provider.
            retrieval = resolve_retrieval(request, deps.pipeline.reranker_config)
            retrieval_query = (
                request.retrieval_query.strip()
                if request.retrieval_query is not None
                else request.question
            )
            if not retrieval_query:
                raise HTTPException(status_code=400, detail="Vyhledávací dotaz nesmí být prázdný.")
            retrieval_started = time.perf_counter()
            candidates = deps.pipeline.retrieve_candidates(retrieval_query, retrieval.params())
            retrieval_ms = ms(time.perf_counter() - retrieval_started)
            baseline_payload = [chunk.as_chunk() for chunk in candidates.baseline]
            if candidates.rerank_active and candidates.baseline:
                preliminary_ms = ms(time.perf_counter() - started)
                yield deps.sse_event(
                    "preliminary_sources",
                    {
                        "question": request.question,
                        "original_question": request.question,
                        "retrieval_query": retrieval_query,
                        "retrieved_chunks": baseline_payload,
                        "sources": [chunk.as_source() for chunk in candidates.baseline],
                    },
                )

            retrieved: list = []
            rerank_seconds = 0.0
            for event in deps.pipeline.apply_rerank_iter(retrieval_query, candidates):
                kind = event[0]
                if kind == "eta":
                    yield deps.sse_event("rerank_progress", {"done": 0, "total": 0, "eta_seconds": event[1]})
                elif kind == "progress":
                    _, done, total, elapsed = event
                    eta = round(elapsed / done * (total - done), 2) if done else None
                    yield deps.sse_event(
                        "rerank_progress",
                        {"done": done, "total": total, "elapsed": round(elapsed, 3), "eta_seconds": eta},
                    )
                else:  # "result"
                    retrieved, rerank_seconds = event[1], event[2]

            rerank_ms = ms(rerank_seconds) if candidates.rerank_active else None

            payload = {
                "question": request.question,
                "original_question": request.question,
                "retrieval_query": retrieval_query,
                "retrieved_chunks": [chunk.as_chunk() for chunk in retrieved],
                "baseline_chunks": baseline_payload,
                "sources": [chunk.as_source() for chunk in retrieved],
                "rerank_time_seconds": round(rerank_seconds, 3) if candidates.rerank_active else None,
            }
            final_sources_ms = ms(time.perf_counter() - started)
            yield deps.sse_event("sources", payload)
            yield deps.sse_event("done", payload)
            deps.analytics.event(
                "turn", context, **fields, status="ok", duration_ms=ms(time.perf_counter() - started),
                total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms,
                time_to_preliminary_sources_ms=preliminary_ms, time_to_final_sources_ms=final_sources_ms,
                http_status=200, error_code=None,
            )
        except HTTPException as exc:
            yield deps.sse_event("error", {"detail": exc.detail})
            deps.analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms, http_status=200, error_code=analytics_error_code(exc, exc.status_code))
        except GeneratorExit:
            deps.analytics.event("turn", context, **fields, status="cancelled", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms, http_status=200, error_code="client_cancelled")
            raise
        except Exception as exc:
            logger.exception("Streaming retrieve failed")
            yield deps.sse_event("error", {"detail": public_error(exc, context="Streaming retrieve")})
            deps.analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms, http_status=200, error_code="retrieval_error")

    return StreamingResponse(
        iterate_and_close(event_stream()),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
