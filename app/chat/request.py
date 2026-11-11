"""Turning a chat request into what the turn uses: the LLM to call, the
retrieval parameters, and the placeholders of its prompts."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from fastapi import HTTPException

from app.chat.policy import require_known_wp
from app.config import Settings
from app.models import ChatRequest, RetrieveRequest
from app.rag.llm import check_public_base_url, validate_api_key
from app.rag.llm_providers import provider_api_key, provider_preset, provider_public_models, resolve_llm_provider
from app.rag.placeholders import (
    DEFAULT_PLACEHOLDERS,
    load_placeholders,
    placeholder_def_from_record,
    placeholder_defs_from_records,
)
from app.chat.prompts import (
    default_system_prompt_template,
    default_user_prompt_template,
    resolve_placeholder_defs,
    template_placeholder_names,
)
from app.retrieval.base import RetrievalParams
from app.retrieval.legacy import RetrievalRefused, resolve
from app.retrieval.registry import Retrievers


def retrieval_params(request: ChatRequest | RetrieveRequest, retrievers: Retrievers) -> RetrievalParams:
    """The request's retrieval fields, sent to the retriever its collection is on."""

    try:
        resolution = resolve(request.wp_id, request.retrieval_backend, request.msearch_collection, retrievers)
    except RetrievalRefused as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    return RetrievalParams(
        retriever=resolution.retriever,
        collection=resolution.collection,
        top_k=request.top_k,
        options={
            "mode": request.msearch_mode,
            "min_confidence": request.msearch_min_confidence,
            "rescore": request.msearch_rescore,
            "min_score": request.min_score,
            "min_relative_score": request.min_relative_score,
            "dense_weight": request.dense_weight,
            "bm25_weight": request.bm25_weight,
        },
        rerank_enabled=request.rerank_enabled,
        rerank_weight=request.rerank_weight,
        rerank_candidates=request.rerank_candidates,
    )


def retrieval_enabled(request: ChatRequest, settings: Settings) -> bool:
    """Whether a request retrieves at all: "Bez zdrojů" and top_k=0 are the same."""

    top_k = settings.top_k if request.top_k is None else request.top_k
    return request.use_sources and top_k > 0


def resolve_llm_request(
    request: ChatRequest,
    *,
    providers: list[dict[str, object]],
    admin_authorized: Callable[[str | None], bool],
) -> tuple[str, str, str | None, str | None]:
    """Provider, model, API key and base URL the request's LLM calls use."""

    require_known_wp(request.wp_id)
    resolved_provider = resolve_llm_provider(request.llm_provider, providers, request.llm_base_url)
    provider_config = provider_preset(resolved_provider, providers, request.llm_base_url)
    resolved_model = request.model or provider_config["default_model"] or (
        provider_config["model_presets"][0] if provider_config["model_presets"] else ""
    )
    browser_api_key = request.llm_api_key.strip() if request.llm_api_key else None
    requested_base_url = request.llm_base_url.strip().rstrip("/") if request.llm_base_url else ""
    provider_base_url = str(provider_config.get("base_url") or "").strip().rstrip("/")
    use_server_api_key = not requested_base_url or requested_base_url == provider_base_url
    # The configured providers are trusted (one may well run on localhost); any
    # other URL comes from the request and must not reach the internal network.
    if not use_server_api_key:
        try:
            check_public_base_url(requested_base_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    server_api_key = provider_api_key(resolved_provider, providers, request.llm_base_url) if use_server_api_key else ""
    resolved_api_key = browser_api_key or server_api_key or None
    public_models = provider_public_models(resolved_provider, providers, request.llm_base_url)
    # Only the browser's own key unlocks a model; the server key pays for public
    # models only. The admin password is checked only when it is needed, so a
    # stale one saved in a browser neither counts as a guess nor, while the
    # shared password is blocked, breaks chats with public models.
    if (
        not browser_api_key
        and resolved_model not in public_models
        and not admin_authorized(request.admin_password)
    ):
        allowed_models = ", ".join(sorted(public_models)) if public_models else provider_config["default_model"]
        raise HTTPException(
            status_code=400,
            detail=(
                f"Model '{resolved_model}' requires your own API key. "
                f"Use Settings in the browser to enter one, unlock all models with the shared password, or choose one of the public models: {allowed_models}."
            ),
        )
    resolved_base_url = request.llm_base_url or provider_config["base_url"]
    if browser_api_key:
        try:
            validate_api_key(browser_api_key, resolved_base_url)
        except RuntimeError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return resolved_provider, resolved_model, resolved_api_key, resolved_base_url


def resolve_chat_placeholders(request: ChatRequest, placeholders_path: Path) -> tuple[dict, dict[str, str]]:
    """Resolve placeholder defs and selections for a chat request.

    As of 14d, ``placeholder_defs`` carries the FULLY RESOLVED effective def for
    each placeholder the prompt uses, already collapsed by the frontend in the
    order inline -> browser-local global -> shared overlay. The server is stateless
    about ``localStorage``, so it treats ``placeholder_defs`` as the highest
    precedence source: this lets browser-local globals (which the server cannot
    see) take effect. The shared overlay (``placeholders.json``) and the
    ``DEFAULT_PLACEHOLDERS`` code floor below it are a harmless fallback for any
    name the request omits. Selections come from the dedicated request fields.
    """

    system_template = (request.system_prompt or "").strip() or default_system_prompt_template()
    user_template = (request.user_prompt_template or "").strip() or default_user_prompt_template()
    names = template_placeholder_names(system_template) | template_placeholder_names(user_template)
    inline_defs = {
        name: placeholder_def_from_record(definition)
        for name, definition in (request.placeholder_defs or {}).items()
        if isinstance(definition, dict)
    }
    shared_global = placeholder_defs_from_records(load_placeholders(placeholders_path))
    defs = resolve_placeholder_defs(
        names,
        inline_defs=inline_defs,
        shared_global_defs=shared_global,
        code_default_defs=DEFAULT_PLACEHOLDERS,
    )
    # The frontend sends a generic ``{placeholderName: value}`` map; the server is
    # agnostic about which names exist (select option name or typed text string).
    selections = {
        str(name): str(value)
        for name, value in (request.selections or {}).items()
        if value is not None
    }
    return defs, selections


def output_budget_length(placeholder_defs: dict, selections: dict[str, str]) -> str:
    """Pick the short/medium/long key used only for output-token budget sizing.

    Output budget is the one place ``length`` stays slightly special: it keys on
    short/medium/long regardless of what text the ``length`` placeholder renders.
    Derive it from the ``length`` selection, falling back to the resolved
    ``length`` def's default (then ``medium``).
    """

    length_def = placeholder_defs.get("length")
    default = length_def.default if length_def is not None else "medium"
    return selections.get("length") or default or "medium"
