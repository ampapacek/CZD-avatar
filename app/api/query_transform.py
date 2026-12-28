"""`/query-transform`."""

from __future__ import annotations

import logging

import httpx
from fastapi import APIRouter, HTTPException, Request

from app.analytics import bind_context, request_context
from app.api import deps
from app.api.chat import WARM_HTTP_REQUEST
from app.auth import history_storage_off
from app.chat.analytics_fields import key_source as turn_key_source
from app.chat.analytics_fields import recorded_provider
from app.chat.answer_cache import AnswerCache, cache_key, transform_key_input
from app.chat.query_transforms import clean_transformed_query, render_query_transform_prompt, valid_lindat_model
from app.models import QueryTransformRequest, QueryTransformResponse
from app.stores.prompt_presets import load_builtin_prompt_overrides

logger = logging.getLogger(__name__)

router = APIRouter()


def _effective_query_transform(
    prompt_preset_id: str | None,
) -> dict[str, object] | None:
    prompt_id = (prompt_preset_id or "").strip()
    if prompt_id:
        saved = deps.find_prompt_preset(prompt_id)
        if saved is not None and saved.get("query_transform") is not None:
            return saved["query_transform"]
        builtin = load_builtin_prompt_overrides(deps.settings.prompt_presets_path).get(prompt_id)
        if builtin is not None:
            return builtin["query_transform"]
    return None


def _resolved_query_transform_action(request: QueryTransformRequest) -> dict[str, object]:
    prompt_id = (request.prompt_preset_id or "").strip()
    # Browser-local/draft prompts are not stored on the server, so their
    # configured action must travel with the request. Server-known and built-in
    # prompts are always resolved from server configuration; do not let a
    # client-supplied action bypass an explicitly disabled prompt.
    if request.action is not None and prompt_id.startswith(("local-", "draft-")):
        return request.action.model_dump()
    transform = _effective_query_transform(request.prompt_preset_id)
    if not transform or not transform.get("enabled"):
        raise HTTPException(status_code=400, detail="Úprava dotazu není pro tento profil povolena.")
    actions = transform.get("actions")
    if not isinstance(actions, list) or not actions:
        raise HTTPException(status_code=400, detail="Profil nemá nakonfigurovanou žádnou úpravu dotazu.")
    action_id = (request.action_id or transform.get("default_action") or "").strip()
    action = next(
        (item for item in actions if isinstance(item, dict) and item.get("id") == action_id),
        None,
    )
    if action is None:
        raise HTTPException(status_code=400, detail="Požadovaná úprava dotazu není v profilu dostupná.")
    return action


def _llm_transform_prompt(action: dict[str, object], question: str, instruction: str | None) -> str:
    template = str(action.get("prompt_template") or "")
    if "{question}" not in template:
        raise HTTPException(
            status_code=400,
            detail="Akce úpravy dotazu nemá platnou šablonu promptu (chybí {question}).",
        )
    return render_query_transform_prompt(template, question, (instruction or "").strip())


def transform_cache_key(request: QueryTransformRequest) -> str | None:
    """The key /query-transform caches this request's transform under, without
    running it; None when it is not cached (not an LLM action) or cannot be
    resolved."""

    try:
        action = _resolved_query_transform_action(request)
        if str(action.get("type") or "").strip() != "llm":
            return None
        prompt = _llm_transform_prompt(action, request.question.strip(), request.instruction)
        provider, model, _, base_url = deps.resolve_llm_request(request)
    except HTTPException:
        return None
    return cache_key(transform_key_input(prompt, provider, model, base_url))


def _cached_transform(cache: AnswerCache | None, key: str) -> str | None:
    # A broken cache must not break the transform: it only costs a fresh one.
    if cache is None:
        return None
    try:
        return cache.get_transform(key)
    except Exception:
        logger.exception("Query transform cache lookup failed")
        return None


@router.post("/query-transform", response_model=QueryTransformResponse)
def transform_query(request: QueryTransformRequest, http_request: Request) -> QueryTransformResponse:
    context = request_context(http_request, deps.settings.analytics_instance_id)
    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Dotaz nesmí být prázdný.")
    action = _resolved_query_transform_action(request)
    action_id = str(action.get("id") or "").strip()
    action_type = str(action.get("type") or "").strip()
    key: str | None = None
    cache_hit = False
    try:
        if action_type == "lindat":
            model = str(action.get("model") or "").strip()
            if not valid_lindat_model(model):
                raise HTTPException(status_code=400, detail="Neplatný model Charles Translatoru.")
            base_url = deps.settings.lindat_translation_base_url.strip().rstrip("/")
            response = httpx.post(
                f"{base_url}/{model}",
                files={"input_text": (None, question)},
                timeout=deps.settings.query_transform_timeout,
            )
            response.raise_for_status()
            transformed = response.text.strip()
        elif action_type == "llm":
            rendered_prompt = _llm_transform_prompt(action, question, request.instruction)
            resolved_provider, resolved_model, resolved_api_key, resolved_base_url = deps.resolve_llm_request(request)
            key_input = transform_key_input(rendered_prompt, resolved_provider, resolved_model, resolved_base_url)
            cache = deps.get_answer_cache()
            key = cache_key(key_input) if cache is not None else None
            cached = _cached_transform(cache, key) if key else None
            if cached:
                transformed, cache_hit = cached, True
            else:
                with bind_context(
                    context,
                    provider=recorded_provider(resolved_provider, resolved_base_url),
                    key_source=turn_key_source(request, resolved_api_key),
                    purpose="query_transform",
                ):
                    generation = deps.pipeline.llm.generate(
                        [{"role": "user", "content": rendered_prompt}],
                        model=resolved_model,
                        api_key=resolved_api_key,
                        base_url=resolved_base_url,
                    )
                transformed = clean_transformed_query(generation.answer)
                # As for answers: "Neukládat" stores nothing, warming always stores.
                if transformed and cache is not None and key and (
                    http_request is WARM_HTTP_REQUEST or not history_storage_off()
                ):
                    try:
                        cache.put_transform(key, key_input, transformed)
                    except Exception:
                        logger.exception("Query transform cache store failed")
            logger.info(
                "Transformed query with provider=%s model=%s action=%s cache_hit=%s",
                resolved_provider,
                resolved_model,
                action_id,
                cache_hit,
            )
        else:
            raise HTTPException(status_code=400, detail="Neznámý způsob úpravy dotazu.")
    except HTTPException:
        raise
    except (httpx.HTTPError, RuntimeError, ValueError) as exc:
        logger.warning("Query transform failed action=%s: %s", action_id, exc)
        raise HTTPException(
            status_code=502,
            detail="Dotaz se nepodařilo upravit. Původní dotaz zůstal beze změny.",
        ) from exc
    if not transformed:
        raise HTTPException(
            status_code=502,
            detail="Úprava dotazu vrátila prázdný výsledek. Původní dotaz zůstal beze změny.",
        )
    return QueryTransformResponse(
        original_question=question,
        transformed_query=transformed,
        action_id=action_id,
        action_type=action_type,
        cache_key=key,
        cache_hit=cache_hit,
    )
