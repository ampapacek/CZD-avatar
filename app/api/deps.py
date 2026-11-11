"""What the routers share: settings, the instance config, the pipeline, the
stores, the LLM provider state, admin and ownership checks."""

from __future__ import annotations

import hmac
import json
import logging
import math
import threading
from pathlib import Path

from fastapi import HTTPException
from pydantic import BaseModel

from app.admin_password_guard import AdminPasswordGuard
from app.analytics import AnalyticsWriter
from app.auth import is_admin_user
from app.chat import analytics_fields, policy as chat_policy, request as chat_request
from app.chat.answer_cache import AnswerCache
from app.config import get_settings
from app.instance import (
    InstanceConfigError,
    get_wp_config,
    group_collections_by_prefix,
    instance_config,
    is_valid_wp_id,
    load_instance_config,
    resolve_wp_id,
    restricted_collection_prefixes,
    restricted_remote_collection_ids,
    set_instance_config,
    shared_presets_enabled,
    wp_collection_prefixes,
)
from app.models import ChatRequest, RetrieveRequest
from app.llm.providers import (
    configured_provider_ids,
    load_provider_configs,
    provider_default_model,
    provider_preset,
    resolve_llm_provider,
)
from app.llm.model_metadata import ReasoningSupport, load_model_metadata, resolve_reasoning_support
from app.retrieval.pipeline import RAGPipeline
from app.stores.prompt_presets import load_prompt_presets
from app.retrieval.registry import missing_extras
from app.retrieval.reranker import build_reranker
from app.stores.shared_history import JsonSharedHistoryStore, SharedHistoryStore

logger = logging.getLogger(__name__)


def _dedupe_preserve_order(items: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        if item and item not in seen:
            seen.add(item)
            result.append(item)
    return result


settings = get_settings()


def _load_instance() -> None:
    """Load the instance config; without a valid one the app does not start."""

    try:
        instance = load_instance_config(settings.instance_config_path)
        provider_ids = set(configured_provider_ids())
        for wp in instance.wps:
            unknown = sorted(set(wp.allowed_providers or []) - provider_ids)
            if unknown:
                raise InstanceConfigError(
                    f"Instance config {instance.source}: WP {wp.id} allowed_providers names "
                    f"provider(s) {', '.join(unknown)} that LLM_PROVIDERS does not configure."
                )
        missing = missing_extras(instance.retrievers, instance.reranker)
        if missing:
            raise InstanceConfigError(f"Instance config {instance.source}: {' '.join(missing)}")
    except InstanceConfigError as exc:
        raise SystemExit(f"Cannot start: {exc}") from None
    set_instance_config(instance)
    restricted = {wp.id: wp.allowed_providers for wp in instance.wps if wp.allowed_providers is not None}
    logger.info(
        "Loaded instance config %s: retrievers=%s reranker=%s wps=%s shared_presets=%s provider_restricted=%s",
        instance.source,
        [f"{entry.id} ({entry.type})" for entry in instance.retrievers],
        instance.reranker.model if instance.reranker else "none",
        [wp.id for wp in instance.wps],
        instance.shared_presets,
        restricted or "none",
    )


_load_instance()
admin_password_guard = AdminPasswordGuard()
analytics = AnalyticsWriter(
    False,
    settings.analytics_dir,
    settings.analytics_instance_id,
)
model_metadata = load_model_metadata(settings.model_metadata_path)
provider_presets: list[dict[str, object]] = []
default_provider = ""
default_provider_preset: dict[str, object] = {}
all_llm_models: list[str] = []
default_model = ""
# `data/models.json` plus whatever the providers' own catalogues added. Keyed by
# model name across every provider, the same way the declared map always was: in
# practice the names are provider-qualified (`openai/gpt-oss-120b` on OpenRouter
# against `gpt-oss-120b` on e-infra), so they do not collide.
model_reasoning: dict[str, ReasoningSupport] = {}
_provider_state_ready = False
# One refresh at a time. The startup prewarm below runs in a worker thread while
# requests are served from other threadpool threads, and a refresh rebuilds
# several module globals in place — two of them running at once could leave a
# request reading a half-replaced set.
_provider_state_lock = threading.Lock()


def refresh_provider_state(force_model_refresh: bool = False) -> None:
    with _provider_state_lock:
        _refresh_provider_state_locked(force_model_refresh)


def _refresh_provider_state_locked(force_model_refresh: bool) -> None:
    global model_metadata, model_reasoning, _provider_state_ready
    global provider_presets, default_provider, default_provider_preset, all_llm_models, default_model
    model_metadata = load_model_metadata(settings.model_metadata_path)
    provider_configs = load_provider_configs(
        force_model_refresh=force_model_refresh,
        model_context_windows=model_metadata.context_windows,
        provider_context_window_defaults=model_metadata.provider_context_windows,
        provider_context_window_ceilings=model_metadata.provider_context_window_ceilings,
        model_reasoning=model_metadata.reasoning,
    )
    provider_presets = [provider.to_dict() for provider in provider_configs]
    model_reasoning = {
        model: support
        for provider in provider_configs
        for model, support in (provider.model_reasoning or {}).items()
    }
    default_provider = resolve_llm_provider(settings.llm_provider, provider_presets)
    default_provider_preset = provider_preset(default_provider, provider_presets)
    provider_model_presets = _dedupe_preserve_order(
        [model for provider in provider_presets for model in provider["model_presets"]]
    )
    default_model = provider_default_model(default_provider, provider_presets)
    all_llm_models = _dedupe_preserve_order(provider_model_presets)
    _provider_state_ready = True
    logger.info(
        "Loaded settings: provider=%s model=%s providers=%s admin_password=%s",
        default_provider,
        default_model,
        [provider["id"] for provider in provider_presets],
        "set" if settings.admin_password else "missing",
    )


def _ensure_provider_state() -> None:
    """Lazily trigger the first provider-state refresh on demand.

    Discovery is deliberately not run at *import* time: it involves slow
    network round-trips, and running it on import means uvicorn's --reload
    doubles the cost (its validation import in the parent process and the real
    import in the spawned worker both trigger it). The lifespan prewarm below
    starts it in the worker process only, off the request path; this remains
    the fallback for anything that reaches a route before that finishes, and
    for tests and scripts that never run the lifespan at all.
    """

    if not _provider_state_ready:
        refresh_provider_state()


def reasoning_payload(model: str | None, provider_id: str | None, effort: str | None) -> dict[str, object]:
    """Request fragment for the model's reasoning setting, or {} to send nothing.

    An effort the model does not declare is dropped rather than forwarded: a
    stale client or a hand-made request must not be able to put an arbitrary
    value into the upstream payload.
    """

    label = str(provider_preset(provider_id or "", provider_presets).get("label") or "")
    support = resolve_reasoning_support(
        model,
        provider_label=label,
        model_reasoning=model_reasoning,
        provider_reasoning_defaults=model_metadata.provider_reasoning,
    )
    if support is None:
        return {}
    return support.payload(effort)


def llm_settings_payload() -> dict[str, object]:
    selected_provider = default_provider_preset
    return {
        "llm_provider": default_provider,
        "llm_base_url": selected_provider["base_url"],
        "llm_model": selected_provider["default_model"],
        "llm_providers": provider_presets,
        "model_presets": selected_provider["model_presets"],
        "all_model_presets": all_llm_models,
        "model_context_windows": model_metadata.context_windows,
        "provider_context_window_defaults": model_metadata.provider_context_windows,
        "model_reasoning": {name: support.as_dict() for name, support in model_reasoning.items()},
        "provider_reasoning_defaults": {
            name: support.as_dict() for name, support in model_metadata.provider_reasoning.items()
        },
        "llm_policy": {
            "provider": default_provider,
            "providers": provider_presets,
            "public_models": selected_provider["public_models"],
            "model_presets": selected_provider["model_presets"],
            "all_models": all_llm_models,
            "custom_model_requires_browser_key": True,
            "unlock_password_enabled": bool(settings.admin_password),
            "models_cache_ttl_seconds": settings.llm_models_cache_ttl_seconds,
        },
    }


pipeline = RAGPipeline(settings, reranker=build_reranker(instance_config().reranker))
shared_history_store: SharedHistoryStore = JsonSharedHistoryStore(settings.shared_history_path)


def refresh_provider_state_in_background() -> None:
    """Re-fetch every provider catalogue, then swap the result in.

    `/settings` takes `_provider_state_lock` on every call, so the slow forced
    fetch runs outside it and only fills the discovery caches; the locked
    rebuild that follows reads those caches and is quick. A provider that fails
    keeps its previous list (the caches fall back to the last good entry).
    """

    load_provider_configs(
        force_model_refresh=True,
        model_context_windows=model_metadata.context_windows,
        provider_context_window_defaults=model_metadata.provider_context_windows,
        provider_context_window_ceilings=model_metadata.provider_context_window_ceilings,
        model_reasoning=model_metadata.reasoning,
    )
    refresh_provider_state()


def _restricted_collection_ids() -> dict[str, list[str]]:
    """Remote collection id -> allowed provider ids: the live collections of
    every provider-restricted WP, plus its configured ids for when the live list
    is unavailable."""

    restricted = restricted_collection_prefixes()
    grouped = live_collections_by_prefix() if restricted else {}
    live = {
        collection["collection_id"]: allowed
        for prefix, allowed in restricted.items()
        for collection in grouped.get(prefix, [])
    }
    return {**live, **restricted_remote_collection_ids()}


def live_collections_by_prefix(force_refresh: bool = False) -> dict[str, list[dict[str, str]]]:
    """The retrievers' live collections by WP collection prefix, newest first.

    Empty when the live list is unavailable, so callers fall back to the WP
    config's collections.
    """

    return group_collections_by_prefix(pipeline.retrievers.list_collections(force_refresh), wp_collection_prefixes())


def enforce_collection_policy(
    wp_id: str | None,
    collection: str | None,
    llm_provider: str | None,
    llm_base_url: str | None,
) -> None:
    chat_policy.enforce_collection_policy(
        wp_id,
        collection,
        llm_provider,
        llm_base_url,
        providers=provider_presets,
        restricted_collections=_restricted_collection_ids(),
    )


def resolve_llm_request(request: ChatRequest) -> tuple[str, str, str | None, str | None]:
    _ensure_provider_state()
    return chat_request.resolve_llm_request(request, providers=provider_presets, admin_authorized=admin_authorized)


def load_questions_for_wp(wp_id: str | None) -> tuple[str, list[str]]:
    candidate = (wp_id or "").strip()
    if candidate and not is_valid_wp_id(candidate):
        raise HTTPException(status_code=404, detail=f"Unknown WP '{candidate}'.")
    resolved_wp_id = resolve_wp_id(candidate)
    wp = get_wp_config(resolved_wp_id)
    if not wp or not wp.questions:
        raise HTTPException(status_code=404, detail=f"No questions are configured for {resolved_wp_id}.")
    return resolved_wp_id, list(wp.questions)


def _questions_for_analytics(wp_id: str | None) -> list[str]:
    try:
        return load_questions_for_wp(wp_id)[1]
    except (HTTPException, OSError, UnicodeError):
        return []


def turn_fields(body: ChatRequest | RetrieveRequest, **fields: object) -> dict[str, object]:
    return analytics_fields.turn_fields(body, settings=settings, known_questions=_questions_for_analytics(body.wp_id), **fields)


def _secure_eq(a: str, b: str) -> bool:
    """Constant-time string compare that tolerates non-ASCII input.

    hmac.compare_digest raises TypeError on str args containing non-ASCII
    characters, so compare the UTF-8 encoded bytes instead.
    """
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def shared_presets() -> list[dict[str, object]]:
    """The shared presets this server offers: none when the instance config
    turns them off."""

    return load_prompt_presets(settings.prompt_presets_path) if shared_presets_enabled() else []


def find_prompt_preset(preset_id: str) -> dict[str, object] | None:
    return next((preset for preset in shared_presets() if preset["id"] == preset_id), None)


# `owners` is what requester_owner_ids() returns: the browser's own id, or with
# accounts the account's id plus the browser ids linked to it. Compute it once
# per request; with accounts it may link the browser id (a database write).
Owners = frozenset[str]


def owned_by(record: dict[str, object], owners: Owners) -> bool:
    owner = str(record.get("owner_id") or "").strip()
    return bool(owner) and any(_secure_eq(owner, candidate) for candidate in owners)


def for_requester(record: dict[str, object], owners: Owners) -> dict[str, object]:
    """A stored record as sent to a browser.

    The owner id is what proves ownership on writes, so it never leaves the
    server; the browser learns only whether the record is its own.
    """

    public = {key: value for key, value in record.items() if key != "owner_id"}
    public["mine"] = owned_by(record, owners)
    return public


def stored_fields(request: BaseModel) -> dict[str, object]:
    # Everything that gets stored counts, the owner id included.
    return request.model_dump(exclude={"admin_password"})


def file_size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def check_saved_item(stored_bytes: int, item: dict[str, object], *, max_item_bytes: int, max_file_bytes: int) -> None:
    # Measured as the files are written (indented): compact JSON would undercount
    # a deeply nested value many times over.
    size = len(json.dumps(item, ensure_ascii=False, indent=2).encode("utf-8"))
    if size > max_item_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"Položka je příliš velká ({size // 1000} kB, nejvýš {max_item_bytes // 1000} kB).",
        )
    if stored_bytes + size > max_file_bytes:
        raise HTTPException(
            status_code=409,
            detail="Na serveru už není místo pro další položky. Smaž nějaké staré, nebo dej vědět správci.",
        )


def shared_password_ok(password: str | None) -> bool:
    """Check the shared ADMIN_PASSWORD, counting wrong guesses server-wide."""

    supplied = (password or "").strip()
    if not settings.admin_password or not supplied:
        return False
    ok, wait = admin_password_guard.check(supplied, settings.admin_password)
    if wait:
        raise HTTPException(
            status_code=429,
            detail=(
                "Sdílené admin heslo je kvůli opakovaným chybným pokusům dočasně zablokované. "
                f"Zkus to znovu za {math.ceil(wait / 60)} min."
            ),
        )
    return ok


def admin_authorized(password: str | None) -> bool:
    """The shared ADMIN_PASSWORD, or a logged-in admin account, which needs none."""

    return is_admin_user() or shared_password_ok(password)


_answer_cache: AnswerCache | None = None
_answer_cache_lock = threading.Lock()


def get_answer_cache() -> AnswerCache | None:
    global _answer_cache
    if not settings.answer_cache_enabled:
        return None
    with _answer_cache_lock:
        if _answer_cache is None:
            _answer_cache = AnswerCache(
                settings.answer_cache_path,
                ttl_seconds=settings.answer_cache_ttl_days * 86400,
                max_entries=settings.answer_cache_max_entries,
            )
    return _answer_cache


def sse_event(event: str, payload: dict[str, object]) -> str:
    data = json.dumps(payload, ensure_ascii=False)
    lines = [f"event: {event}"]
    lines.extend(f"data: {line}" for line in data.splitlines() or [""])
    return "\n".join(lines) + "\n\n"
