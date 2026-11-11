from __future__ import annotations

import asyncio
import contextvars
import functools
import hashlib
import json
import logging
import hmac
import math
import random
import re
import threading
import time
import httpx
from collections import Counter
from collections.abc import Iterator
from html import escape
from pathlib import Path
from contextlib import asynccontextmanager, closing, suppress

from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.chat.answer_cache import (
    CACHE_VERSION as ANSWER_CACHE_VERSION,
    AnswerCache,
    cache_key as answer_cache_key,
    is_cacheable as answer_is_cacheable,
)
from app.chat import answer_cache, cache_warming
from app.chat.analytics_fields import key_source as turn_key_source, turn_fields
from app.chat.turn import TurnDeps, TurnEvent, run_turn
from app.chat.policy import (
    enforce_msearch_collection_policy,
    enforce_retrieval_backend_policy,
    require_known_wp,
)
from app.chat.request import (
    output_budget_length,
    resolve_chat_placeholders,
    resolve_llm_request,
    retrieval_params,
)
from app.auth import (
    AuthMiddleware,
    account_payload,
    count_request,
    current_user,
    get_store as get_account_store,
    history_storage_off,
    is_admin_user,
    new_owner_id,
    requester_owner_ids,
    router as auth_router,
)
from app.admin_password_guard import AdminPasswordGuard
from app.config import get_settings
from app.analytics import (
    AnalyticsWriter,
    bind_context,
    configure as configure_analytics,
    endpoint_host,
    error_code as analytics_error_code,
    estimated_tokens,
    ms,
    request_context,
    text_lengths,
)
from app.logging_config import configure_logging
from app.models import (
    AnswerCacheFilter,
    AnswerCachePinRequest,
    AnswerCacheWarmRequest,
    BuiltinPromptOverride,
    BuiltinPromptOverrideSaveRequest,
    ChatRequest,
    ChatResponse,
    HealthResponse,
    Placeholder,
    PlaceholderSaveRequest,
    PromptPreset,
    PromptPresetSaveRequest,
    QueryTransformRequest,
    QueryTransformResponse,
    RetrieveRequest,
    RetrieveResponse,
    SharedHistoryItem,
    SharedHistorySaveRequest,
    SharedHistoryUpdateRequest,
    UnlockRequest,
    UnlockResponse,
)
from app.rag.model_metadata import (
    ReasoningSupport,
    load_model_metadata,
    resolve_reasoning_support,
)
from app.rag.pipeline import RAGPipeline
from app.rag.reranker import reranker_model_available
from app.rag.prompt_presets import (
    delete_builtin_prompt_override,
    delete_prompt_preset,
    load_builtin_prompt_overrides,
    load_prompt_presets,
    save_builtin_prompt_override,
    save_prompt_preset,
)
from app.stores.shared_history import JsonSharedHistoryStore, SharedHistoryStore, new_item as new_shared_item
from app.chat.query_transforms import clean_transformed_query, render_query_transform_prompt, valid_lindat_model
from app.rag.placeholders import (
    DEFAULT_PLACEHOLDERS,
    delete_placeholder,
    effective_global_placeholders,
    load_placeholders,
    placeholder_name,
    save_placeholder,
)
from app.rag.llm_providers import (
    configured_provider_ids,
    load_provider_configs,
    provider_default_model,
    provider_preset,
    resolve_llm_provider,
)
from app.rag.llm import llm_timeout
from app.chat.prompts import (
    default_system_prompt_template,
    default_user_prompt_template,
)
from app.chat.token_budget import PromptBudgetError
from app.rag.wp_config import (
    InstanceConfigError,
    builtin_prompt_names,
    default_wp_id,
    get_wp_config,
    group_collections_by_prefix,
    is_valid_wp_id,
    load_instance_config,
    resolve_wp_id,
    restricted_collection_prefixes,
    restricted_msearch_collection_ids,
    set_instance_config,
    shared_presets_enabled,
    wp_collection_prefixes,
    wp_public_payload,
)


logger = logging.getLogger(__name__)


class _QuietWarmPolls(logging.Filter):
    """Drop the access-log line for each poll of the warming status (every 2 s
    while the Cache dialog shows a run); its failures are still logged."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        return not (
            isinstance(args, tuple) and len(args) == 5
            and args[1] == "GET" and str(args[2]).endswith("/answer-cache/warm") and args[4] == 200
        )


logging.getLogger("uvicorn.access").addFilter(_QuietWarmPolls())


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
    except InstanceConfigError as exc:
        raise SystemExit(f"Cannot start: {exc}") from None
    set_instance_config(instance)
    restricted = {wp.id: wp.allowed_providers for wp in instance.wps if wp.allowed_providers is not None}
    logger.info(
        "Loaded instance config %s: wps=%s shared_presets=%s provider_restricted=%s",
        instance.source,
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


def _refresh_provider_state(force_model_refresh: bool = False) -> None:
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
        _refresh_provider_state()


def _reasoning_payload(model: str | None, provider_id: str | None, effort: str | None) -> dict[str, object]:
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


def _llm_settings_payload() -> dict[str, object]:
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


pipeline = RAGPipeline(settings)
shared_history_store: SharedHistoryStore = JsonSharedHistoryStore(settings.shared_history_path)


def _refresh_provider_state_in_background() -> None:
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
    _refresh_provider_state()


async def _run_discovery(phase: str, jobs) -> None:
    for label, work in jobs:
        started = time.perf_counter()
        try:
            await asyncio.to_thread(work)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("%s %s failed; keeping the previous result", phase, label)
        else:
            logger.info("%s %s finished in %.2fs", phase, label, time.perf_counter() - started)


async def _prewarm_discovery() -> None:
    """Fill the discovery caches at startup instead of on the first request.

    `/settings` needs the provider catalogues and the live mSearch collection
    list, and both were fetched by whichever request asked for them first —
    measured at roughly 4.8s and 0.6s on a cold worker, which is exactly the
    delay before the WP, prompt and collection controls can be populated.
    Warming them here means the browser's first `/settings` usually finds them
    ready.

    This does not make `/settings` non-blocking: a request that arrives before
    the prewarm finishes still waits, now on the same work already in flight.
    Failures are logged and left to the request path to retry.
    """

    await _run_discovery(
        "Startup",
        (
            ("provider discovery", _refresh_provider_state),
            ("mSearch collection discovery", pipeline.retrievers.list_collections),
        ),
    )


async def _discovery_loop(interval_seconds: float) -> None:
    """Startup discovery, then a forced re-fetch every `interval_seconds`.

    Keeping the caches fresh here means a request never has to fetch: their
    TTLs (`LLM_MODELS_CACHE_TTL_SECONDS`, `MSEARCH_COLLECTIONS_CACHE_TTL_SECONDS`)
    are set longer than the interval, so they only expire if this refresh has
    been failing for a while. Each uvicorn worker runs its own loop.
    """

    await _prewarm_discovery()
    if interval_seconds <= 0:
        return
    while True:
        await asyncio.sleep(interval_seconds)
        await _run_discovery(
            "Scheduled",
            (
                ("provider discovery", _refresh_provider_state_in_background),
                (
                    "mSearch collection discovery",
                    functools.partial(pipeline.retrievers.list_collections, force_refresh=True),
                ),
            ),
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    global analytics
    log_path = configure_logging("api")
    logger.info("Starting API; log file: %s", log_path)
    analytics = configure_analytics(
        settings.analytics_enabled,
        settings.analytics_dir,
        settings.analytics_instance_id,
    )
    if settings.auth_enabled:
        # Create the database now, so a bad AUTH_DB_PATH fails the start, not the first login.
        logger.info("User accounts enabled; database: %s", get_account_store().path)
    discovery = asyncio.create_task(_discovery_loop(settings.discovery_refresh_interval_seconds))
    yield
    logger.info("Shutting down API")
    discovery.cancel()
    with suppress(asyncio.CancelledError):
        await discovery
    pipeline.close()


app = FastAPI(title="rag-avatar", version="0.1.0", lifespan=lifespan)
app.add_middleware(AuthMiddleware)
app.include_router(auth_router)


@app.exception_handler(RequestValidationError)
async def _validation_error(request: Request, exc: RequestValidationError) -> Response:
    """FastAPI's 422, but with ASCII escapes: the default echoes the input, and
    a lone surrogate from JSON cannot be encoded as UTF-8, so the 422 became a 500."""

    body = json.dumps({"detail": jsonable_encoder(exc.errors())}, ensure_ascii=True)
    return Response(body, status_code=422, media_type="application/json")

static_dir = Path(__file__).parent / "static"
ufal_logo_path = static_dir / "logo_ufal_110u.png"
app.mount("/static", StaticFiles(directory=static_dir), name="static")

def _restricted_msearch_collection_ids() -> dict[str, list[str]]:
    """mSearch collection id -> allowed provider ids: the live collections of
    every provider-restricted WP, plus its configured ids for when the live list
    is unavailable."""

    restricted = restricted_collection_prefixes()
    grouped = _live_collections_by_prefix() if restricted else {}
    live = {
        collection["collection_id"]: allowed
        for prefix, allowed in restricted.items()
        for collection in grouped.get(prefix, [])
    }
    return {**live, **restricted_msearch_collection_ids()}


def _live_collections_by_prefix(force_refresh: bool = False) -> dict[str, list[dict[str, str]]]:
    """The retrievers' live collections by WP collection prefix, newest first.

    Empty when the live list is unavailable, so callers fall back to the WP
    config's collections.
    """

    return group_collections_by_prefix(pipeline.retrievers.list_collections(force_refresh), wp_collection_prefixes())


def _enforce_msearch_collection_policy(
    wp_id: str | None,
    msearch_collection: str | None,
    llm_provider: str | None,
    llm_base_url: str | None,
) -> None:
    enforce_msearch_collection_policy(
        wp_id,
        msearch_collection,
        llm_provider,
        llm_base_url,
        providers=provider_presets,
        restricted_collections=_restricted_msearch_collection_ids(),
    )


def _resolve_llm_request(request: ChatRequest) -> tuple[str, str, str | None, str | None]:
    _ensure_provider_state()
    return resolve_llm_request(request, providers=provider_presets, admin_authorized=_admin_authorized)


def _retrieval_enabled(request: ChatRequest) -> bool:
    return pipeline.retrieval_enabled(use_sources=request.use_sources, top_k=request.top_k)


_VERSIONED_ASSET_RE = re.compile(r"(static/([\w./-]+))\?v=[^\"']*")


def _asset_version(path: Path) -> str:
    """Short content hash of a static file, cached until the file changes."""

    stat = path.stat()
    return _hash_file(path, stat.st_mtime_ns, stat.st_size)


@functools.lru_cache(maxsize=64)
def _hash_file(path: Path, mtime_ns: int, size: int) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:12]


def _render_page(name: str = "index.html") -> str:
    """A static page with every `static/<file>?v=...` pointed at that file's content hash.

    The hash changes exactly when the file does, so a deploy never has to bump a
    version by hand and a browser never keeps running last week's app.js.
    """

    def versioned(match: re.Match[str]) -> str:
        asset = static_dir / match.group(2)
        try:
            return f"{match.group(1)}?v={_asset_version(asset)}"
        except OSError:
            return match.group(0)

    html = (static_dir / name).read_text(encoding="utf-8")
    html = html.replace("{{APP_TITLE}}", escape(settings.app_title))
    return _VERSIONED_ASSET_RE.sub(versioned, html)


@app.get("/", include_in_schema=False)
def index() -> HTMLResponse:
    # no-cache: the browser may store the page but must revalidate it on every
    # load. A heuristically cached index.html pinned old asset versions and
    # served a stale UI long after a deploy.
    return HTMLResponse(_render_page(), headers={"Cache-Control": "no-cache"})


@app.get("/login", include_in_schema=False)
def login_page() -> Response:
    # AuthMiddleware sends logged-out visitors of "/" here; anyone else belongs in the app.
    if not settings.auth_enabled or current_user.get() is not None:
        return RedirectResponse("./", status_code=303)
    return HTMLResponse(_render_page("login.html"), headers={"Cache-Control": "no-cache"})


@app.get("/logo_ufal_110u.png", include_in_schema=False)
def ufal_logo() -> FileResponse:
    return FileResponse(ufal_logo_path)


@app.get("/favicon.ico", include_in_schema=False)
@app.get("/apple-touch-icon.png", include_in_schema=False)
@app.get("/apple-touch-icon-precomposed.png", include_in_schema=False)
def site_icon() -> FileResponse:
    # Browsers and iOS request these legacy root paths regardless of the
    # <link rel="icon"> tag; serve the SVG mark so they stop 404ing.
    return FileResponse(static_dir / "favicon.svg", media_type="image/svg+xml")


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="ok", collection=settings.qdrant_collection)


@app.get("/settings")
def get_public_settings(request: Request, owner_id: str | None = None) -> dict[str, object]:
    if request.headers.get("x-app-open") == "1":
        analytics.event(
            "app_open",
            request_context(request, settings.analytics_instance_id),
            status="ok",
            duration_ms=None,
        )
    _refresh_provider_state()
    owners = requester_owner_ids(owner_id)
    return {
        "placeholders": [
            _for_requester(record, owners)
            for record in effective_global_placeholders(settings.placeholders_path)
        ],
        "top_k": settings.top_k,
        "embedding_model": settings.embedding_model,
        **_llm_settings_payload(),
        "collection": settings.qdrant_collection,
        "retrieval_backend": settings.retrieval_backend,
        "retrieval_backends": pipeline.retrievers.ids(),
        "retrieval_defaults": {
            "dense_weight": 0.7,
            "bm25_weight": 0.3,
            "min_score": settings.min_score,
            "min_relative_score": settings.min_relative_score,
            "msearch_min_confidence": settings.msearch_min_confidence,
            "top_k_min": 0,
            "top_k_max": 50,
            "rerank_enabled": settings.reranker_enabled,
            "rerank_weight": settings.reranker_weight,
            "rerank_model": settings.reranker_model,
            "rerank_candidates": settings.reranker_candidates,
            "rerank_available": reranker_model_available(settings.reranker_model),
            # Server-side mSearch cross-encoder rescoring is always available (no
            # local model needed); only meaningful for the mSearch backend.
            "msearch_rescore": settings.msearch_rescore,
        },
        "token_budget_defaults": {
            "context_window_tokens": settings.context_window_tokens,
            "output_token_budget_short": settings.output_token_budget_short,
            "output_token_budget_medium": settings.output_token_budget_medium,
            "output_token_budget_long": settings.output_token_budget_long,
            "min_prompt_chunks": settings.min_prompt_chunks,
            "token_budget_safety_margin": settings.token_budget_safety_margin,
            "conversation_summary_trigger_tokens": settings.conversation_summary_trigger_tokens,
            "conversation_summary_trigger_messages": settings.conversation_summary_trigger_messages,
            "conversation_recent_messages": settings.conversation_recent_messages,
        },
        "msearch_defaults": {
            "collection": settings.msearch_collection,
            "mode": settings.msearch_mode,
            "modes": ["hybrid", "semantic", "keyword"],
            "max_results": settings.msearch_max_results,
            "min_confidence": settings.msearch_min_confidence,
        },
        "prompt_defaults": {
            "system_prompt": default_system_prompt_template(),
            "user_prompt_template": default_user_prompt_template(),
        },
        "wps": _wps_payload_with_live_collections(),
        "default_wp": default_wp_id(),
        "shared_presets": shared_presets_enabled(),
        "account": account_payload(current_user.get()),
        "answer_cache_enabled": settings.answer_cache_enabled,
    }


def _wps_payload_with_live_collections(force_refresh: bool = False) -> list[dict[str, object]]:
    """WP payload with each WP's collections replaced by the live mSearch list.

    The live list (cached 1h) holds every collection version for the WP, newest
    first. When it is unavailable the static WP config collections are kept as the
    offline fallback.
    """

    grouped = _live_collections_by_prefix(force_refresh)
    payload = wp_public_payload()
    builtin_overrides = load_builtin_prompt_overrides(settings.prompt_presets_path)
    for wp in payload:
        for prompt in wp["builtin_prompts"]:
            override = builtin_overrides.get(prompt["id"])
            if override is not None:
                prompt["query_transform"] = override["query_transform"]
        live = grouped.get(wp["collection_prefix"], []) if wp["collection_prefix"] else []
        if not live:
            continue
        static_collections = wp["collections"]
        configured_default = next(
            (
                collection
                for collection in static_collections
                if collection["id"] == wp["default_collection_id"]
            ),
            None,
        )
        wp["collections"] = [
            {
                "id": entry["collection_id"],
                "label": entry["collection_name"],
                "msearch_collection_id": entry["collection_id"],
            }
            for entry in live
        ]
        default_live = _configured_default_live_collection(configured_default, live)
        # Prefer the configured default when it is present in the live list;
        # otherwise default to the newest live version.
        wp["default_collection_id"] = (default_live or live[0])["collection_id"]
    return payload


def _configured_default_live_collection(
    configured: object,
    live: list[dict[str, str]],
) -> dict[str, str] | None:
    if not isinstance(configured, dict):
        return None

    configured_label = str(configured.get("label") or "").strip()
    configured_msearch_id = str(configured.get("msearch_collection_id") or "").strip()
    for entry in live:
        if configured_label and entry["collection_name"] == configured_label:
            return entry
        if configured_msearch_id and entry["collection_id"] == configured_msearch_id:
            return entry
    return None


# Anyone can press the refresh button, so a forced refresh of the provider model
# lists and mSearch collections runs at most this often for the whole server.
PROVIDER_REFRESH_COOLDOWN_SECONDS = 60.0
_provider_refresh_lock = threading.Lock()
_last_forced_provider_refresh = float("-inf")


def _claim_forced_provider_refresh() -> bool:
    global _last_forced_provider_refresh
    now = time.monotonic()
    with _provider_refresh_lock:
        if now - _last_forced_provider_refresh < PROVIDER_REFRESH_COOLDOWN_SECONDS:
            return False
        _last_forced_provider_refresh = now
        return True


@app.post("/llm-providers/refresh")
def refresh_llm_providers() -> dict[str, object]:
    forced = _claim_forced_provider_refresh()
    # Within the cooldown: answer with the lists fetched moments ago.
    _refresh_provider_state(force_model_refresh=forced)
    # A forced refresh re-fetches the live collection list too, so the refresh
    # button updates the per-WP collection options (not just on next load).
    return {**_llm_settings_payload(), "wps": _wps_payload_with_live_collections(force_refresh=forced)}


def _load_questions_for_wp(wp_id: str | None) -> tuple[str, list[str]]:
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
        return _load_questions_for_wp(wp_id)[1]
    except (HTTPException, OSError, UnicodeError):
        return []


def _turn_fields(body: ChatRequest | RetrieveRequest, **fields: object) -> dict[str, object]:
    return turn_fields(body, settings=settings, known_questions=_questions_for_analytics(body.wp_id), **fields)


@app.get("/questions/random")
def random_question(wp_id: str | None = None) -> dict[str, str]:
    resolved_wp_id, questions = _load_questions_for_wp(wp_id)
    return {"question": random.choice(questions), "wp_id": resolved_wp_id}


@app.get("/questions")
def list_questions(wp_id: str | None = None) -> dict[str, object]:
    resolved_wp_id, questions = _load_questions_for_wp(wp_id)
    return {"questions": questions, "wp_id": resolved_wp_id}


PROMPT_PRESET_FORBIDDEN_DETAIL = (
    "Tento sdílený prompt patří jinému prohlížeči. Odemkni ho sdíleným heslem, abys ho mohl změnit."
)


def _secure_eq(a: str, b: str) -> bool:
    """Constant-time string compare that tolerates non-ASCII input.

    hmac.compare_digest raises TypeError on str args containing non-ASCII
    characters, so compare the UTF-8 encoded bytes instead.
    """
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


SHARED_PRESETS_DISABLED_DETAIL = "Sdílené profily jsou na tomto serveru vypnuté."


def _shared_presets() -> list[dict[str, object]]:
    """The shared presets this server offers: none when the instance config
    turns them off."""

    return load_prompt_presets(settings.prompt_presets_path) if shared_presets_enabled() else []


def _require_shared_presets() -> None:
    if not shared_presets_enabled():
        raise HTTPException(status_code=403, detail=SHARED_PRESETS_DISABLED_DETAIL)


def _find_prompt_preset(preset_id: str) -> dict[str, object] | None:
    return next((preset for preset in _shared_presets() if preset["id"] == preset_id), None)


# `owners` is what requester_owner_ids() returns: the browser's own id, or with
# accounts the account's id plus the browser ids linked to it. Compute it once
# per request; with accounts it may link the browser id (a database write).
Owners = frozenset[str]


def _owned_by(record: dict[str, object], owners: Owners) -> bool:
    owner = str(record.get("owner_id") or "").strip()
    return bool(owner) and any(_secure_eq(owner, candidate) for candidate in owners)


def _for_requester(record: dict[str, object], owners: Owners) -> dict[str, object]:
    """A stored record as sent to a browser.

    The owner id is what proves ownership on writes, so it never leaves the
    server; the browser learns only whether the record is its own.
    """

    public = {key: value for key, value in record.items() if key != "owner_id"}
    public["mine"] = _owned_by(record, owners)
    return public


# What anyone can store through the shared lists. Each save rewrites the whole
# JSON file, so the file is capped as well as each item. A per-browser count
# would not help: the browser makes up its own id, so a script just uses new ones.
SHARED_HISTORY_LIMITS = {"max_item_bytes": 1_000_000, "max_file_bytes": 50_000_000}
PROMPT_PRESET_LIMITS = {"max_item_bytes": 200_000, "max_file_bytes": 10_000_000}
PLACEHOLDER_LIMITS = {"max_item_bytes": 50_000, "max_file_bytes": 5_000_000}


def _stored_fields(request: BaseModel) -> dict[str, object]:
    # Everything that gets stored counts, the owner id included.
    return request.model_dump(exclude={"admin_password"})


def _file_size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def _check_saved_item(stored_bytes: int, item: dict[str, object], *, max_item_bytes: int, max_file_bytes: int) -> None:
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


def _can_modify_prompt_preset(
    preset: dict[str, object],
    owner_id: str | None,
    password: str | None,
) -> bool:
    return _owned_by(preset, requester_owner_ids(owner_id)) or _admin_authorized(password)


def _shared_password_ok(password: str | None) -> bool:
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


def _admin_authorized(password: str | None) -> bool:
    """The shared ADMIN_PASSWORD, or a logged-in admin account, which needs none."""

    return is_admin_user() or _shared_password_ok(password)


def _require_admin_password(password: str | None) -> None:
    if not _admin_authorized(password):
        raise HTTPException(
            status_code=403,
            detail="Úpravy vestavěných profilů vyžadují admin přístup.",
        )


def _builtin_prompt_exists(prompt_id: str) -> bool:
    return prompt_id in builtin_prompt_names()


@app.get("/prompt-presets", response_model=list[PromptPreset])
def get_prompt_presets(owner_id: str | None = None) -> list[PromptPreset]:
    owners = requester_owner_ids(owner_id)
    return [
        PromptPreset(**_for_requester(preset, owners))
        for preset in _shared_presets()
    ]


@app.post("/unlock", response_model=UnlockResponse)
def unlock_models(request: UnlockRequest) -> UnlockResponse:
    return UnlockResponse(unlocked=_shared_password_ok(request.password))


@app.post("/prompt-presets", response_model=PromptPreset)
def post_prompt_preset(request: PromptPresetSaveRequest) -> PromptPreset:
    _require_shared_presets()
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Prompt preset name is required.")
    require_known_wp(request.wp_id)
    existing = _find_prompt_preset(request.id) if request.id else None
    if existing is not None and not _can_modify_prompt_preset(existing, request.owner_id, request.admin_password):
        raise HTTPException(status_code=403, detail=PROMPT_PRESET_FORBIDDEN_DETAIL)
    _check_saved_item(_file_size(settings.prompt_presets_path), _stored_fields(request), **PROMPT_PRESET_LIMITS)
    try:
        preset = save_prompt_preset(
            settings.prompt_presets_path,
            name=name,
            system_prompt=request.system_prompt,
            user_prompt_template=request.user_prompt_template,
            wp_id=request.wp_id,
            note=request.note,
            placeholders={
                name: definition.model_dump() for name, definition in request.placeholders.items()
            },
            query_transform=(
                request.query_transform.model_dump()
                if request.query_transform is not None
                else None
            ),
            preset_id=request.id,
            owner_id=new_owner_id(request.owner_id),
        )
    except OSError as exc:
        logger.exception("Could not save prompt preset to %s", settings.prompt_presets_path)
        raise HTTPException(
            status_code=500,
            detail="Sdílený prompt se nepodařilo uložit na server.",
        ) from exc
    return PromptPreset(**_for_requester(preset, requester_owner_ids(request.owner_id)))


@app.put(
    "/prompt-presets/builtin-overrides/{prompt_id}",
    response_model=BuiltinPromptOverride,
)
def put_builtin_prompt_override(
    prompt_id: str,
    request: BuiltinPromptOverrideSaveRequest,
) -> BuiltinPromptOverride:
    _require_admin_password(request.admin_password)
    if not _builtin_prompt_exists(prompt_id):
        raise HTTPException(status_code=404, detail="Vestavěný prompt nebyl nalezen.")
    try:
        override = save_builtin_prompt_override(
            settings.prompt_presets_path,
            prompt_id,
            request.query_transform.model_dump(),
        )
    except OSError as exc:
        logger.exception(
            "Could not save built-in prompt override to %s",
            settings.prompt_presets_path,
        )
        raise HTTPException(
            status_code=500,
            detail="Transformaci vestavěného promptu se nepodařilo uložit.",
        ) from exc
    return BuiltinPromptOverride(prompt_id=prompt_id, **override)


@app.delete(
    "/prompt-presets/builtin-overrides/{prompt_id}",
    status_code=204,
)
def remove_builtin_prompt_override(
    prompt_id: str,
    admin_password: str | None = None,
) -> Response:
    _require_admin_password(admin_password)
    if not _builtin_prompt_exists(prompt_id):
        raise HTTPException(status_code=404, detail="Vestavěný prompt nebyl nalezen.")
    try:
        delete_builtin_prompt_override(settings.prompt_presets_path, prompt_id)
    except OSError as exc:
        logger.exception(
            "Could not delete built-in prompt override from %s",
            settings.prompt_presets_path,
        )
        raise HTTPException(
            status_code=500,
            detail="Výchozí nastavení transformace se nepodařilo obnovit.",
        ) from exc
    return Response(status_code=204)


@app.delete("/prompt-presets/{preset_id}", status_code=204)
def remove_prompt_preset(
    preset_id: str,
    owner_id: str | None = None,
    admin_password: str | None = None,
) -> Response:
    _require_shared_presets()
    existing = _find_prompt_preset(preset_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Prompt preset not found.")
    if not _can_modify_prompt_preset(existing, owner_id, admin_password):
        raise HTTPException(status_code=403, detail=PROMPT_PRESET_FORBIDDEN_DETAIL)
    delete_prompt_preset(settings.prompt_presets_path, preset_id)
    return Response(status_code=204)


def _effective_query_transform(
    prompt_preset_id: str | None,
) -> dict[str, object] | None:
    prompt_id = (prompt_preset_id or "").strip()
    if prompt_id:
        saved = _find_prompt_preset(prompt_id)
        if saved is not None and saved.get("query_transform") is not None:
            return saved["query_transform"]
        builtin = load_builtin_prompt_overrides(settings.prompt_presets_path).get(prompt_id)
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


@app.post("/query-transform", response_model=QueryTransformResponse)
def transform_query(request: QueryTransformRequest, http_request: Request) -> QueryTransformResponse:
    context = request_context(http_request, settings.analytics_instance_id)
    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Dotaz nesmí být prázdný.")
    action = _resolved_query_transform_action(request)
    action_id = str(action.get("id") or "").strip()
    action_type = str(action.get("type") or "").strip()
    try:
        if action_type == "lindat":
            model = str(action.get("model") or "").strip()
            if not valid_lindat_model(model):
                raise HTTPException(status_code=400, detail="Neplatný model Charles Translatoru.")
            base_url = settings.lindat_translation_base_url.strip().rstrip("/")
            response = httpx.post(
                f"{base_url}/{model}",
                files={"input_text": (None, question)},
                timeout=settings.query_transform_timeout,
            )
            response.raise_for_status()
            transformed = response.text.strip()
        elif action_type == "llm":
            template = str(action.get("prompt_template") or "")
            if "{question}" not in template:
                raise HTTPException(
                    status_code=400,
                    detail="Akce úpravy dotazu nemá platnou šablonu promptu (chybí {question}).",
                )
            instruction = (request.instruction or "").strip()
            rendered_prompt = render_query_transform_prompt(template, question, instruction)
            resolved_provider, resolved_model, resolved_api_key, resolved_base_url = _resolve_llm_request(request)
            with bind_context(
                context,
                provider=resolved_provider,
                key_source=turn_key_source(request, resolved_api_key),
                purpose="query_transform",
            ):
                generation = pipeline.llm.generate(
                    [{"role": "user", "content": rendered_prompt}],
                    model=resolved_model,
                    api_key=resolved_api_key,
                    base_url=resolved_base_url,
                )
            transformed = clean_transformed_query(generation.answer)
            logger.info(
                "Transformed query with provider=%s model=%s action=%s",
                resolved_provider,
                resolved_model,
                action_id,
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
    )


SHARED_HISTORY_FORBIDDEN_DETAIL = (
    "Tento sdílený záznam patří jinému prohlížeči. Odemkni ho sdíleným heslem, abys ho mohl smazat."
)


def _can_modify_shared_history_item(
    item: dict[str, object], owner_id: str | None, password: str | None
) -> bool:
    return _owned_by(item, requester_owner_ids(owner_id)) or _admin_authorized(password)


@app.get("/shared-history", response_model=list[SharedHistoryItem])
def get_shared_history(owner_id: str | None = None) -> list[SharedHistoryItem]:
    # Link-only items stay out of the list, except for the browser that owns them.
    owners = requester_owner_ids(owner_id)
    return [
        SharedHistoryItem(**_for_requester(item, owners))
        for item in shared_history_store.list()
        if item["visibility"] == "listed" or _owned_by(item, owners)
    ]


@app.get("/shared-history/{item_id}", response_model=SharedHistoryItem)
def get_shared_history_item(item_id: str, owner_id: str | None = None) -> SharedHistoryItem:
    item = shared_history_store.get(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Sdílená položka nebyla nalezena.")
    return SharedHistoryItem(**_for_requester(item, requester_owner_ids(owner_id)))


@app.patch("/shared-history/{item_id}", response_model=SharedHistoryItem)
def patch_shared_history_item(item_id: str, request: SharedHistoryUpdateRequest) -> SharedHistoryItem:
    existing = shared_history_store.get(item_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Sdílená položka nebyla nalezena.")
    if not _can_modify_shared_history_item(existing, request.owner_id, request.admin_password):
        raise HTTPException(
            status_code=403,
            detail="Tento sdílený záznam patří jinému prohlížeči. Odemkni ho sdíleným heslem, abys ho mohl změnit.",
        )
    # The item as it will be stored: an edited note joins the existing answer.
    merged = {**existing, "note": existing.get("note", "") if request.note is None else request.note}
    _check_saved_item(shared_history_store.size_bytes(), merged, **SHARED_HISTORY_LIMITS)
    updated = shared_history_store.update(
        item_id,
        visibility=request.visibility,
        note=request.note,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Sdílená položka nebyla nalezena.")
    return SharedHistoryItem(**_for_requester(updated, requester_owner_ids(request.owner_id)))


@app.post("/shared-history", response_model=SharedHistoryItem)
def post_shared_history(request: SharedHistorySaveRequest) -> SharedHistoryItem:
    _check_saved_item(shared_history_store.size_bytes(), _stored_fields(request), **SHARED_HISTORY_LIMITS)
    item = new_shared_item(
        owner_id=new_owner_id(request.owner_id),
        author_name=request.author_name,
        note=request.note,
        question=request.question,
        answer=request.answer,
        reasoning=request.reasoning,
        mode=request.mode,
        settings=request.settings,
        sources=request.sources,
        retrieved_chunks=request.retrieved_chunks,
        source_count=request.source_count,
        created_at=request.created_at,
        model_used=request.model_used,
        upstream_model=request.upstream_model,
        response_time_seconds=request.response_time_seconds,
        token_budget=request.token_budget,
        visibility=request.visibility,
    )
    shared_history_store.add(item)
    return SharedHistoryItem(**_for_requester(item, requester_owner_ids(request.owner_id)))


@app.delete("/shared-history/{item_id}", status_code=204)
def remove_shared_history_item(
    item_id: str,
    owner_id: str | None = None,
    admin_password: str | None = None,
) -> Response:
    existing = shared_history_store.get(item_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Shared history item not found.")
    if not _can_modify_shared_history_item(existing, owner_id, admin_password):
        raise HTTPException(status_code=403, detail=SHARED_HISTORY_FORBIDDEN_DETAIL)
    shared_history_store.delete(item_id)
    return Response(status_code=204)


PLACEHOLDER_FORBIDDEN_DETAIL = (
    "Tato sdílená proměnná patří jinému prohlížeči. Odemkni ji sdíleným heslem, abys ji mohl změnit."
)
BUILTIN_PLACEHOLDER_FORBIDDEN_DETAIL = (
    "Vestavěnou sdílenou proměnnou může na serveru změnit jen uživatel se sdíleným heslem."
)


def _find_placeholder(name: str) -> dict[str, object] | None:
    return next(
        (item for item in load_placeholders(settings.placeholders_path) if item["name"] == name),
        None,
    )


def _can_modify_placeholder(placeholder: dict[str, object], owner_id: str | None, password: str | None) -> bool:
    if str(placeholder.get("name") or "") in DEFAULT_PLACEHOLDERS:
        return _admin_authorized(password)
    return _owned_by(placeholder, requester_owner_ids(owner_id)) or _admin_authorized(password)


@app.get("/placeholders", response_model=list[Placeholder])
def get_placeholders(owner_id: str | None = None) -> list[Placeholder]:
    owners = requester_owner_ids(owner_id)
    return [
        Placeholder(**_for_requester(item, owners))
        for item in load_placeholders(settings.placeholders_path)
    ]


@app.post("/placeholders", response_model=Placeholder)
def post_placeholder(request: PlaceholderSaveRequest) -> Placeholder:
    # Checked under the name it will be stored as, so "LENGTH " cannot slip past
    # the checks for "length".
    name = placeholder_name(request.name)
    if not name:
        raise HTTPException(status_code=400, detail="Placeholder name is required.")
    existing = _find_placeholder(name)
    if existing is None and name in DEFAULT_PLACEHOLDERS and not _admin_authorized(request.admin_password):
        raise HTTPException(status_code=403, detail=BUILTIN_PLACEHOLDER_FORBIDDEN_DETAIL)
    if existing is not None and not _can_modify_placeholder(existing, request.owner_id, request.admin_password):
        if name in DEFAULT_PLACEHOLDERS:
            raise HTTPException(status_code=403, detail=BUILTIN_PLACEHOLDER_FORBIDDEN_DETAIL)
        raise HTTPException(status_code=403, detail=PLACEHOLDER_FORBIDDEN_DETAIL)
    _check_saved_item(_file_size(settings.placeholders_path), _stored_fields(request), **PLACEHOLDER_LIMITS)
    record = save_placeholder(
        settings.placeholders_path,
        name=name,
        label=request.label,
        kind=request.kind,
        help=request.help,
        default=request.default,
        options=[option.model_dump() for option in request.options],
        owner_id=new_owner_id(request.owner_id),
    )
    return Placeholder(**_for_requester(record, requester_owner_ids(request.owner_id)))


@app.delete("/placeholders/{name}", status_code=204)
def remove_placeholder(
    name: str,
    owner_id: str | None = None,
    admin_password: str | None = None,
) -> Response:
    existing = _find_placeholder(name)
    if existing is None:
        raise HTTPException(status_code=404, detail="Placeholder not found.")
    if not _can_modify_placeholder(existing, owner_id, admin_password):
        if name in DEFAULT_PLACEHOLDERS:
            raise HTTPException(status_code=403, detail=BUILTIN_PLACEHOLDER_FORBIDDEN_DETAIL)
        raise HTTPException(status_code=403, detail=PLACEHOLDER_FORBIDDEN_DETAIL)
    delete_placeholder(settings.placeholders_path, name)
    return Response(status_code=204)


@app.post("/retrieve", response_model=RetrieveResponse)
def retrieve(request: RetrieveRequest, http_request: Request) -> RetrieveResponse:
    started = time.perf_counter()
    context = request_context(http_request, settings.analytics_instance_id)
    fields = _turn_fields(request, operation="retrieve_only", mode="blocking")
    try:
        # No mSearch provider gate here: retrieve-only returns chunks to the
        # browser and never sends them to an LLM. The gate exists solely to keep
        # gated (e.g. WP2) content from reaching a provider outside AI Ufal, so
        # the selected provider is irrelevant for retrieval and must not cause a
        # spurious accept/reject based on the server's default provider.
        enforce_retrieval_backend_policy(request.wp_id, request.retrieval_backend)
        retrieval_query = (
            request.retrieval_query.strip()
            if request.retrieval_query is not None
            else request.question
        )
        if not retrieval_query:
            raise HTTPException(status_code=400, detail="Vyhledávací dotaz nesmí být prázdný.")
        retrieval_timings: dict[str, float | None] = {}
        chunks, baseline_chunks = pipeline.retrieve_with_baseline(
            retrieval_query,
            retrieval_params(request),
            timings=retrieval_timings,
        )
        retrieval_ms = ms(retrieval_timings.get("retrieval_seconds") or 0.0)
        rerank_ms = ms(retrieval_timings["rerank_seconds"]) if retrieval_timings.get("rerank_seconds") is not None else None
    except HTTPException as exc:
        analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), http_status=exc.status_code, error_code=analytics_error_code(exc, exc.status_code))
        # Intended 4xx from policy enforcement must keep its status, not become 500.
        raise
    except Exception as exc:
        analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), http_status=500, error_code="retrieval_error")
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    analytics.event("turn", context, **fields, status="ok", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms, http_status=200, error_code=None)
    return RetrieveResponse(
        question=request.question,
        original_question=request.question,
        retrieval_query=retrieval_query,
        retrieved_chunks=[chunk.as_chunk() for chunk in chunks],
        baseline_chunks=[chunk.as_chunk() for chunk in baseline_chunks],
    )


@app.post("/retrieve/stream")
def retrieve_stream(request: RetrieveRequest, http_request: Request) -> StreamingResponse:
    context = request_context(http_request, settings.analytics_instance_id)
    fields = _turn_fields(request, operation="retrieve_only", mode="streaming")

    def event_stream():
        started = time.perf_counter()
        retrieval_ms = None
        rerank_ms = None
        preliminary_ms = None
        final_sources_ms = None
        try:
            # No mSearch provider gate here for the same reason as /retrieve:
            # retrieve-only never sends chunks to an LLM provider.
            enforce_retrieval_backend_policy(request.wp_id, request.retrieval_backend)
            retrieval_query = (
                request.retrieval_query.strip()
                if request.retrieval_query is not None
                else request.question
            )
            if not retrieval_query:
                raise HTTPException(status_code=400, detail="Vyhledávací dotaz nesmí být prázdný.")
            retrieval_started = time.perf_counter()
            candidates = pipeline.retrieve_candidates(retrieval_query, retrieval_params(request))
            retrieval_ms = ms(time.perf_counter() - retrieval_started)
            baseline_payload = [chunk.as_chunk() for chunk in candidates.baseline]
            if candidates.rerank_active and candidates.baseline:
                preliminary_ms = ms(time.perf_counter() - started)
                yield _sse_event(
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
            for event in pipeline.apply_rerank_iter(retrieval_query, candidates):
                kind = event[0]
                if kind == "eta":
                    yield _sse_event("rerank_progress", {"done": 0, "total": 0, "eta_seconds": event[1]})
                elif kind == "progress":
                    _, done, total, elapsed = event
                    eta = round(elapsed / done * (total - done), 2) if done else None
                    yield _sse_event(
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
            yield _sse_event("sources", payload)
            yield _sse_event("done", payload)
            analytics.event(
                "turn", context, **fields, status="ok", duration_ms=ms(time.perf_counter() - started),
                total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms,
                time_to_preliminary_sources_ms=preliminary_ms, time_to_final_sources_ms=final_sources_ms,
                http_status=200, error_code=None,
            )
        except HTTPException as exc:
            yield _sse_event("error", {"detail": exc.detail})
            analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms, http_status=200, error_code=analytics_error_code(exc, exc.status_code))
        except GeneratorExit:
            analytics.event("turn", context, **fields, status="cancelled", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms, http_status=200, error_code="client_cancelled")
            raise
        except Exception as exc:
            logger.exception("Streaming retrieve failed")
            yield _sse_event("error", {"detail": str(exc)})
            analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), retrieval_ms=retrieval_ms, rerank_ms=rerank_ms, http_status=200, error_code="retrieval_error")

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/chat", response_model=ChatResponse)
def chat(request: ChatRequest, http_request: Request) -> ChatResponse:
    placeholder_defs, selections = resolve_chat_placeholders(request, settings.placeholders_path)
    length = output_budget_length(placeholder_defs, selections)
    started = time.perf_counter()
    context = request_context(http_request, settings.analytics_instance_id)
    resolved_provider = request.llm_provider
    resolved_model = request.model
    resolved_api_key = None
    resolved_base_url = request.llm_base_url
    fields = _turn_fields(
        request,
        operation="chat",
        mode="blocking",
        provider=resolved_provider,
        requested_model=resolved_model,
        base_url=resolved_base_url,
        key_source="browser" if request.llm_api_key and request.llm_api_key.strip() else "none",
    )
    try:
        if request.retrieval_query is not None and not clean_transformed_query(request.retrieval_query):
            raise HTTPException(status_code=400, detail="Vyhledávací dotaz nesmí být prázdný.")
        resolved_provider, resolved_model, resolved_api_key, resolved_base_url = _resolve_llm_request(request)
        key_source = turn_key_source(request, resolved_api_key)
        fields.update(provider=resolved_provider, requested_model=resolved_model, endpoint_host=endpoint_host(resolved_base_url), key_source=key_source)
        # With retrieval off no collection content reaches the provider, so the
        # per-WP provider restriction does not apply.
        if _retrieval_enabled(request):
            _enforce_msearch_collection_policy(
                request.wp_id,
                request.msearch_collection or settings.msearch_collection,
                resolved_provider,
                resolved_base_url,
            )
            enforce_retrieval_backend_policy(request.wp_id, request.retrieval_backend)
        with bind_context(context, provider=resolved_provider, key_source=key_source, purpose="answer"):
            response = pipeline.chat(
                question=request.question,
            length=length,
            placeholder_defs=placeholder_defs,
            selections=selections,
            system_prompt=request.system_prompt,
            user_prompt_template=request.user_prompt_template,
            conversation_history=request.conversation_history,
            conversation_summary=request.conversation_summary,
            retrieval=retrieval_params(request),
            model=resolved_model,
            llm_api_key=resolved_api_key,
            llm_base_url=resolved_base_url,
            context_window_tokens=request.context_window_tokens,
            output_token_budget_short=request.output_token_budget_short,
            output_token_budget_medium=request.output_token_budget_medium,
            output_token_budget_long=request.output_token_budget_long,
            min_prompt_chunks=request.min_prompt_chunks,
            token_budget_safety_margin=request.token_budget_safety_margin,
            conversation_summary_trigger_tokens=request.conversation_summary_trigger_tokens,
            rewrite_query_for_retrieval=request.rewrite_query_for_retrieval,
            retrieval_query_override=request.retrieval_query,
                use_retrieval_query_for_answer=request.use_retrieval_query_for_answer,
                reasoning=_reasoning_payload(resolved_model, resolved_provider, request.reasoning_effort),
                use_sources=request.use_sources,
            )
        # A pydantic model, not a mapping — analytics splats it as kwargs.
        budget = response.token_budget.model_dump() if response.token_budget else {}
        event_fields = {
            **fields,
            "retrieval_query_was_rewritten": response.retrieval_query_was_rewritten,
            "retrieval_query_rewrite_attempted": response.retrieval_query_rewrite_attempted,
            "retrieval_query_rewrite_skip_reason": response.retrieval_query_rewrite_skip_reason,
            "upstream_model": response.upstream_model,
        }
        analytics.event(
            "turn", context, **event_fields, status="ok", duration_ms=ms(time.perf_counter() - started),
            total_ms=ms(time.perf_counter() - started),
            retrieval_ms=ms(response.retrieval_time_seconds) if response.retrieval_time_seconds is not None else None,
            rerank_ms=ms(response.rerank_time_seconds) if response.rerank_time_seconds is not None else None,
            prompt_prepare_ms=ms(response.prompt_prepare_time_seconds) if response.prompt_prepare_time_seconds is not None else None,
            generation_ms=ms(response.generation_time_seconds) if response.generation_time_seconds is not None else None,
            http_status=200, error_code=None,
            **text_lengths(response.answer, "answer"), answer_tokens_estimated=estimated_tokens(response.answer),
            warning_count=len(response.chunk_budget_warnings), **budget,
        )
        return response
    except PromptBudgetError as exc:
        analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), http_status=400, error_code="token_budget")
        raise HTTPException(status_code=400, detail=exc.to_payload()) from exc
    except HTTPException as exc:
        analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), http_status=exc.status_code, error_code=analytics_error_code(exc, exc.status_code))
        # Intended 4xx from policy/model enforcement must keep its status, not become 500.
        raise
    except Exception as exc:
        analytics.event("turn", context, **fields, status="error", duration_ms=ms(time.perf_counter() - started), total_ms=ms(time.perf_counter() - started), http_status=500, error_code=analytics_error_code(exc))
        raise HTTPException(status_code=500, detail=str(exc)) from exc


_answer_cache: AnswerCache | None = None
_answer_cache_lock = threading.Lock()
# Pause between the pieces of a replayed answer; tests replace it.
_replay_sleep = time.sleep

def _get_answer_cache() -> AnswerCache | None:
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


def _chat_cache_key(request: ChatRequest) -> str | None:
    """The key /chat/stream would store this request's answer under; None when
    the answer is not cached or the model cannot be resolved."""

    if not answer_is_cacheable(request):
        return None
    try:
        provider, model, _, base_url = _resolve_llm_request(request)
    except HTTPException:
        return None
    placeholder_defs, selections = resolve_chat_placeholders(request, settings.placeholders_path)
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
            settings=settings,
            retrieval_enabled=_retrieval_enabled(request),
        )
    )


@app.post("/chat/stream")
def chat_stream(request: ChatRequest, http_request: Request) -> StreamingResponse:
    events, quota_headers = _chat_events(request, http_request)
    return StreamingResponse(
        events,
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
        settings=settings,
        pipeline=pipeline,
        analytics=analytics,
        resolve_llm=_resolve_llm_request,
        enforce_collection_policy=_enforce_msearch_collection_policy,
        enforce_backend_policy=enforce_retrieval_backend_policy,
        reasoning_payload=_reasoning_payload,
        answer_cache=_get_answer_cache,
        count_request=count_request,
        replay_sleep=lambda seconds: _replay_sleep(seconds),
    )


def _chat_events(request: ChatRequest, http_request: Request) -> tuple[Iterator[str], dict[str, str]]:
    """The SSE events of /chat/stream and its quota headers; warming the
    cache consumes them in-process. A request over the daily limit raises."""

    events, quota_headers = run_turn(
        request,
        deps=_turn_deps(),
        analytics_context=request_context(http_request, settings.analytics_instance_id),
        fields=_turn_fields(
            request,
            operation="chat",
            mode="streaming",
            provider=request.llm_provider,
            requested_model=request.model,
            base_url=request.llm_base_url,
            key_source="browser" if request.llm_api_key and request.llm_api_key.strip() else "none",
        ),
        # "Neukládat": a cached answer may still be replayed, but nothing is stored.
        # Warming always stores: that is its whole point, whatever the admin chose.
        store_in_cache=http_request is _WARM_HTTP_REQUEST or not history_storage_off(),
    )
    return _sse_stream(events), quota_headers


def _sse_stream(events: Iterator[TurnEvent]) -> Iterator[str]:
    # Closing this stream (the client went away) must reach the turn, which
    # then records the turn as cancelled.
    with closing(events):
        for event in events:
            yield _sse_event(event.kind, event.payload)


# Admin Cache dialog -----------------------------------------------------------
# Admin access as elsewhere: a logged-in admin account, or the shared admin
# password, sent in a header so it stays out of URLs and access logs.

# Rows the list returns; the rest is counted but left out.
ANSWER_CACHE_LIST_LIMIT = 500


def _admin_answer_cache(admin_password: str | None) -> AnswerCache:
    if not _admin_authorized(admin_password):
        raise HTTPException(status_code=403, detail="Správa cache vyžaduje admin přístup.")
    cache = _get_answer_cache()
    if cache is None:
        raise HTTPException(status_code=404, detail="Cache odpovědí je vypnutá (ANSWER_CACHE_ENABLED).")
    return cache


def _answer_cache_entries(cache: AnswerCache) -> list[dict[str, object]]:
    """The live entries, each marked stale when it was made for another server
    configuration or cache version: an identical request now has another key,
    so such an entry is never hit again."""

    def as_stored(value: object) -> object:
        # Path and similar values compared in their JSON form.
        return json.loads(json.dumps(value, ensure_ascii=False, default=str))
    names = {
        **builtin_prompt_names(),
        **{preset["id"]: preset.get("name") for preset in _shared_presets()},
    }
    entries = cache.entries()
    for entry in entries:
        # The entry's settings are those of the parts that ran for it.
        server = entry.pop("server") or {}
        entry["stale"] = entry.pop("cache_version") != ANSWER_CACHE_VERSION or server != {
            name: as_stored(getattr(settings, name, None)) for name in server
        }
        entry["prompt_preset_name"] = names.get(entry["prompt_preset_id"])
    return entries


def _matches(entry: dict[str, object], selection: AnswerCacheFilter) -> bool:
    query = (selection.q or "").strip().casefold()
    return (
        (not selection.wp_id or entry["wp_id"] == selection.wp_id)
        and (not selection.llm_provider or entry["llm_provider"] == selection.llm_provider)
        and (not selection.model or entry["model"] == selection.model)
        and (selection.pinned is None or entry["pinned"] == selection.pinned)
        and (selection.stale is None or entry["stale"] == selection.stale)
        and (not query or query in str(entry["question"]).casefold())
        and (not selection.prompt_preset_id or entry["prompt_preset_id"] == selection.prompt_preset_id)
        and (not selection.collection or entry["collection"] == selection.collection)
    )


@app.get("/answer-cache")
def list_answer_cache(
    wp_id: str | None = None,
    llm_provider: str | None = None,
    model: str | None = None,
    pinned: bool | None = None,
    stale: bool | None = None,
    q: str | None = None,
    prompt_preset_id: str | None = None,
    collection: str | None = None,
    x_admin_password: str | None = Header(default=None),
) -> dict[str, object]:
    cache = _admin_answer_cache(x_admin_password)
    entries = _answer_cache_entries(cache)
    selection = AnswerCacheFilter(
        wp_id=wp_id, llm_provider=llm_provider, model=model, pinned=pinned, stale=stale, q=q,
        prompt_preset_id=prompt_preset_id, collection=collection,
    )
    matching = [entry for entry in entries if _matches(entry, selection)]
    # The provider, model, profile and collection filters offer what is
    # stored, whatever the filter.
    models = Counter((entry["llm_provider"], entry["model"]) for entry in entries if entry["model"])
    profiles = Counter(
        (entry["prompt_preset_id"], entry["prompt_preset_name"]) for entry in entries if entry["prompt_preset_id"]
    )
    collections = Counter(entry["collection"] for entry in entries if entry["collection"])
    return {
        "stats": {
            "entries": len(entries),
            "pinned": sum(entry["pinned"] for entry in entries),
            "stale": sum(entry["stale"] for entry in entries),
            "hits": sum(entry["hit_count"] for entry in entries),
            "size_bytes": cache.size_bytes(),
            "ttl_days": settings.answer_cache_ttl_days,
            "max_entries": settings.answer_cache_max_entries,
        },
        "matching": len(matching),
        "entries": matching[:ANSWER_CACHE_LIST_LIMIT],
        "models": [
            {"llm_provider": provider, "model": model, "entries": count}
            for (provider, model), count in sorted(models.items(), key=lambda item: (item[0][0] or "", item[0][1]))
        ],
        "profiles": [
            {"prompt_preset_id": preset_id, "prompt_preset_name": name, "entries": count}
            for (preset_id, name), count in sorted(profiles.items(), key=lambda item: (item[0][1] or item[0][0]).casefold())
        ],
        "collections": [{"collection": value, "entries": count} for value, count in sorted(collections.items())],
    }


# Warming runs one at a time, in worker threads of this process; a restart
# ends it. Before /answer-cache/{key}, which would match these paths too.
_warm_run: cache_warming.WarmRun | None = None
_warm_lock = threading.Lock()
# Warming requests carry no browser headers, so analytics sees them as "api".
_WARM_HTTP_REQUEST = Request({"type": "http", "method": "POST", "path": "/chat/stream", "headers": []})


def _warm_fetch(path: str, params: dict[str, str]) -> object:
    """What scripts/warm_cache.py reads over HTTP, read in-process."""

    if path == "/settings":
        return jsonable_encoder(get_public_settings(_WARM_HTTP_REQUEST))
    if path == "/prompt-presets":
        return jsonable_encoder(get_prompt_presets())
    if path == "/questions":
        return list_questions(params.get("wp_id"))
    raise ValueError(path)


def _warm_stream(body: dict[str, object]) -> Iterator[str]:
    """The lines of /chat/stream for one request, as warm() reads them."""

    with llm_timeout(settings.cache_warm_llm_timeout_seconds):
        try:
            events, _ = _chat_events(ChatRequest(**body), _WARM_HTTP_REQUEST)
        except HTTPException as exc:
            yield _sse_event("error", {"detail": exc.detail})
            return
        with closing(events):
            for event in events:
                yield from event.split("\n")


def _warm_status() -> dict[str, object]:
    return _warm_run.snapshot() if _warm_run is not None else {"state": "idle"}


@app.get("/answer-cache/warm")
def get_answer_cache_warm(x_admin_password: str | None = Header(default=None)) -> dict[str, object]:
    _admin_answer_cache(x_admin_password)
    return _warm_status()


@app.post("/answer-cache/warm")
def start_answer_cache_warm(
    request: AnswerCacheWarmRequest, x_admin_password: str | None = Header(default=None)
) -> dict[str, object]:
    """Count the requests and how many are already cached (dry_run), or start
    warming. The answers are pinned."""

    global _warm_run
    cache = _admin_answer_cache(x_admin_password)
    options = request.model_dump(include={"wp", "questions", "profile", "provider", "model", "collection"})
    try:
        # The shared password unlocks the models that are not public, as for
        # the script; an admin account unlocks them by itself (the workers run
        # in its context).
        jobs = cache_warming.build_jobs(_warm_fetch, options, settings.admin_password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if request.dry_run:
        keys = (_chat_cache_key(ChatRequest(**job.body)) for job in jobs)
        return {"jobs": len(jobs), "cached": sum(1 for key in keys if key and cache.contains(key))}
    if not jobs:
        raise HTTPException(status_code=400, detail="Výběru neodpovídá žádný požadavek.")
    with _warm_lock:
        if _warm_run is not None and not _warm_run.finished:
            raise HTTPException(status_code=409, detail="Předgenerování už běží.")
        cached = 0
        if not request.force:
            # The answers already there are pinned now, so the workers only
            # wait on the ones to generate and the count is right from the start.
            to_generate = []
            for job in jobs:
                key = _chat_cache_key(ChatRequest(**job.body))
                if key and cache.contains(key) and cache.pin(key):
                    cached += 1
                else:
                    to_generate.append(job)
            jobs = to_generate
        run = cache_warming.WarmRun(
            jobs,
            lambda job: cache_warming.warm(_warm_stream, cache, job, request.force),
            request.concurrency,
            cached,
        )
        # Each worker in its own copy of this request's context, so it runs as
        # the logged-in admin, if any.
        run.start(lambda work: functools.partial(contextvars.copy_context().run, work))
        _warm_run = run
    logger.info(
        "Answer cache warming started: %d requests, %d already cached, concurrency %d",
        len(jobs), cached, run.concurrency,
    )
    return run.snapshot()


@app.post("/answer-cache/warm/cancel")
def cancel_answer_cache_warm(x_admin_password: str | None = Header(default=None)) -> dict[str, object]:
    """Drop the requests not started yet; the running ones finish."""

    _admin_answer_cache(x_admin_password)
    if _warm_run is not None:
        _warm_run.cancel()
    return _warm_status()


@app.get("/answer-cache/{key}")
def get_answer_cache_entry(key: str, x_admin_password: str | None = Header(default=None)) -> dict[str, object]:
    stored = _admin_answer_cache(x_admin_password).peek(key)
    if stored is None:
        raise HTTPException(status_code=404, detail="Záznam v cache neexistuje.")
    key_input, payload = stored
    # Credentials never reach the key input; the prompts are long but are the
    # point of a preview.
    return {"key": key, "settings": key_input, "answer": payload.get("answer", ""), "sources": payload.get("sources", [])}


@app.put("/answer-cache/{key}/pin")
def pin_answer_cache_entry(
    key: str,
    body: AnswerCachePinRequest,
    x_admin_password: str | None = Header(default=None),
) -> dict[str, object]:
    cache = _admin_answer_cache(x_admin_password)
    if not (cache.pin(key) if body.pinned else cache.unpin(key)):
        raise HTTPException(status_code=404, detail="Záznam v cache neexistuje.")
    return {"key": key, "pinned": body.pinned}


@app.delete("/answer-cache/{key}", status_code=204)
def delete_answer_cache_entry(key: str, x_admin_password: str | None = Header(default=None)) -> Response:
    if not _admin_answer_cache(x_admin_password).delete(key):
        raise HTTPException(status_code=404, detail="Záznam v cache neexistuje.")
    return Response(status_code=204)


@app.post("/answer-cache/delete")
def delete_answer_cache_entries(
    selection: AnswerCacheFilter,
    x_admin_password: str | None = Header(default=None),
) -> dict[str, object]:
    """Delete every entry the filter matches, beyond the listed ones too."""

    cache = _admin_answer_cache(x_admin_password)
    keys = [entry["key"] for entry in _answer_cache_entries(cache) if _matches(entry, selection)]
    return {"deleted": cache.delete_many(keys)}


def _sse_event(event: str, payload: dict[str, object]) -> str:
    data = json.dumps(payload, ensure_ascii=False)
    lines = [f"event: {event}"]
    lines.extend(f"data: {line}" for line in data.splitlines() or [""])
    return "\n".join(lines) + "\n\n"

