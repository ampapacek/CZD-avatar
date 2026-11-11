"""The fields of a "turn" analytics event that describe the request."""

from __future__ import annotations

from app.analytics import endpoint_host, question_metadata
from app.config import Settings
from app.models import ChatRequest, RetrieveRequest
from app.instance import builtin_prompt_names, resolve_wp_id
from app.instance import default_collection


def prompt_kind(prompt_id: str | None) -> str:
    clean = (prompt_id or "").strip()
    if clean in builtin_prompt_names():
        return "builtin"
    if clean.startswith(("local-", "draft-")) or not clean:
        return "custom"
    return "shared"


def key_source(request: ChatRequest, resolved_api_key: str | None) -> str:
    if request.llm_api_key and request.llm_api_key.strip():
        return "browser"
    return "server" if resolved_api_key else "none"


def turn_fields(
    body: ChatRequest | RetrieveRequest,
    *,
    settings: Settings,
    known_questions: list[str],
    operation: str,
    mode: str,
    provider: str | None = None,
    requested_model: str | None = None,
    base_url: str | None = None,
    key_source: str = "none",
) -> dict[str, object]:
    retrieval = body.retrieval
    use_sources = getattr(body, "use_sources", True)
    return {
        **question_metadata(body.question, known_questions),
        "wp_id": resolve_wp_id(body.wp_id),
        "operation": operation,
        "mode": mode,
        "provider": provider,
        "requested_model": requested_model,
        "upstream_model": None,
        "endpoint_host": endpoint_host(base_url),
        "key_source": key_source,
        "prompt_kind": prompt_kind(body.prompt_preset_id),
        "prompt_id": body.prompt_preset_id,
        "use_sources": use_sources,
        # As the request sent them; an omitted value is the server default.
        "retriever": retrieval.retriever or default_collection(body.wp_id).retriever,
        "collection": retrieval.collection if use_sources else None,
        "retrieval_options": dict(retrieval.options),
        "top_k": retrieval.top_k,
        "rerank_enabled": retrieval.rerank.enabled,
        "rerank_weight": retrieval.rerank.weight,
        "rerank_candidates": retrieval.rerank.candidates,
        "query_transform_ms": body.query_transform_ms,
        "query_transform_kind": body.query_transform_kind,
        "retrieval_query_was_rewritten": None,
    }
