"""The LLM providers of the instance config, with their model lists filled
in from discovery and their model metadata resolved.

The `[[providers]]` tables are parsed by `app.llm.config`; this module adds what
is only known at run time (the discovered model list and the context sizes and
reasoning support the providers publish) and the API key from `.env`.
"""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Sequence
from dataclasses import dataclass
from fnmatch import fnmatchcase
from typing import Any

import httpx

from app.config import load_env_values
from app.llm.config import ProviderEntry
from app.llm.model_metadata import (
    MIN_CONTEXT_WINDOW_TOKENS,
    OFF_EFFORTS,
    ReasoningSupport,
    sort_efforts,
)

logger = logging.getLogger(__name__)

_DEFAULT_MODELS_CACHE_TTL_SECONDS = 172800.0


@dataclass(slots=True)
class ModelDiscoveryCacheEntry:
    models: tuple[str, ...]
    refreshed_at: float
    error: str = ""


@dataclass(slots=True)
class ModelContextDiscoveryCacheEntry:
    context_windows: dict[str, int]
    refreshed_at: float
    error: str = ""


@dataclass(slots=True)
class ModelCatalogDiscoveryCacheEntry:
    """One read of a provider's own `/models` catalogue.

    Reasoning support and context length come from the same records, so they are
    fetched and cached together rather than costing two requests for one page.
    """

    reasoning: dict[str, ReasoningSupport]
    context_windows: dict[str, int]
    refreshed_at: float
    error: str = ""


_model_discovery_cache: dict[str, ModelDiscoveryCacheEntry] = {}
_model_context_discovery_cache: dict[str, ModelContextDiscoveryCacheEntry] = {}
_model_catalog_discovery_cache: dict[str, ModelCatalogDiscoveryCacheEntry] = {}


def _parse_float(value: str | None, default: float) -> float:
    if value is None:
        return default
    try:
        parsed = float(value.strip())
    except ValueError:
        return default
    return parsed if parsed >= 0 else default


def _normalize_provider_id(value: str | None) -> str:
    return re.sub(r"[^a-z0-9_]+", "_", (value or "").strip().lower()).strip("_")


@dataclass(frozen=True, slots=True)
class LLMProviderConfig:
    id: str
    label: str
    base_url: str
    api_key: str
    default_model: str
    public_models: tuple[str, ...]
    model_presets: tuple[str, ...]
    supports_streaming: bool
    api_key_label: str
    discover_models: bool
    models_url: str | None = None
    model_context_windows: dict[str, int] | None = None
    model_reasoning: dict[str, ReasoningSupport] | None = None
    default_context_window_tokens: int | None = None
    # For a model without its own declaration.
    reasoning_default: ReasoningSupport | None = None
    curated_model_filter: bool = False
    model_display_names: dict[str, str] | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "base_url": self.base_url,
            "api_key_label": self.api_key_label,
            "default_model": self.default_model,
            "public_models": list(self.public_models),
            "model_presets": list(self.model_presets),
            "supports_streaming": self.supports_streaming,
            "discover_models": self.discover_models,
            "models_url": self.models_url,
            "model_context_windows": dict(self.model_context_windows or {}),
            "model_reasoning": {
                name: support.as_dict() for name, support in (self.model_reasoning or {}).items()
            },
            "default_context_window_tokens": self.default_context_window_tokens,
            "reasoning_default": self.reasoning_default.as_dict() if self.reasoning_default else None,
            "curated_model_filter": self.curated_model_filter,
            "model_display_names": dict(self.model_display_names or {}),
        }


def _extract_model_names(payload: Any) -> list[str]:
    names: list[str] = []
    if isinstance(payload, dict):
        for key in ("models", "data"):
            value = payload.get(key)
            if isinstance(value, list):
                names.extend(_extract_model_names(value))
    elif isinstance(payload, list):
        for item in payload:
            if isinstance(item, str):
                name = item.strip()
                if name:
                    names.append(name)
                continue
            if isinstance(item, dict):
                for key in ("id", "name", "model", "slug"):
                    value = item.get(key)
                    if isinstance(value, str) and value.strip():
                        names.append(value.strip())
                        break
    return names


def _model_name_from_record(record: dict[str, Any]) -> str:
    for key in ("id", "name", "model", "model_name", "model_id", "base_model_id"):
        value = record.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _context_size_from_model_info(record: dict[str, Any]) -> int | None:
    model_info = record.get("model_info")
    if isinstance(model_info, dict):
        raw_tokens = model_info.get("context_size")
        try:
            tokens = int(raw_tokens)
        except (TypeError, ValueError):
            return None
        if tokens >= 1024:
            return tokens
    return None


def _extract_model_context_windows(payload: Any, model_names: list[str] | tuple[str, ...]) -> dict[str, int]:
    windows: dict[str, int] = {}
    known_models = tuple(dict.fromkeys(model for model in model_names if model))
    known_model_set = set(known_models)

    def visit(value: Any, inherited_name: str = "") -> None:
        if isinstance(value, list):
            for item in value:
                visit(item, inherited_name)
            return
        if not isinstance(value, dict):
            return

        name = _model_name_from_record(value) or inherited_name
        context_size = _context_size_from_model_info(value)
        if context_size is not None:
            if name and name in known_model_set:
                windows[name] = context_size
            elif not name and len(known_models) == 1:
                windows[known_models[0]] = context_size

        for key in ("data", "models", "items"):
            child = value.get(key)
            if isinstance(child, (list, dict)):
                visit(child, name)

    visit(payload)
    return windows


def _reasoning_from_catalog_record(record: dict[str, Any]) -> ReasoningSupport | None:
    """One catalogue entry's reasoning support, or None when it declares none.

    Written against OpenRouter's `/api/v1/models`, which publishes exactly the
    fields the instance config states by hand: `reasoning.mandatory`,
    `reasoning.supported_efforts`, and the request parameters it accepts.

    Two shapes deliberately return None. A record with no `reasoning` object at
    all is a model that does not reason. A record that says only
    `{"mandatory": false}` — Anthropic's, which take a thinking *budget* rather
    than a level — declares nothing we can express, so we send nothing and offer
    no control, which is what happened before discovery existed.
    """

    reasoning = record.get("reasoning")
    if not isinstance(reasoning, dict):
        return None

    supported_parameters = record.get("supported_parameters")
    accepted = {str(name) for name in supported_parameters} if isinstance(supported_parameters, list) else set()
    param = "reasoning" if "reasoning" in accepted or not accepted else "reasoning_effort"

    raw_efforts = reasoning.get("supported_efforts")
    efforts = (
        tuple(str(effort).strip() for effort in raw_efforts if str(effort).strip())
        if isinstance(raw_efforts, list)
        else ()
    )
    mandatory = bool(reasoning.get("mandatory"))
    if mandatory:
        # Same rule the config loader applies to a hand-written declaration: a model that
        # cannot stop reasoning must not be offered a switch that says it can.
        efforts = tuple(effort for effort in efforts if effort not in OFF_EFFORTS)
    if not efforts and not mandatory:
        return None

    return ReasoningSupport(
        param=param,
        efforts=sort_efforts(efforts),
        # No default: discovery adds a control, it does not change how the model
        # answers for anyone who never touches it. The instance config is where a
        # deliberate default goes.
        default=None,
        mandatory=mandatory,
        note="Discovered from the provider catalogue.",
    )


def _context_length_from_catalog_record(record: dict[str, Any]) -> int | None:
    """A catalogue record's context length.

    OpenRouter publishes it flat as `context_length`, unlike e-infra's LiteLLM,
    which nests `model_info.context_size` — so both keys are tried and the
    nested one is reused rather than reimplemented.
    """

    raw_tokens = record.get("context_length")
    if raw_tokens is None:
        return _context_size_from_model_info(record)
    try:
        tokens = int(raw_tokens)
    except (TypeError, ValueError):
        return None
    return tokens if tokens >= MIN_CONTEXT_WINDOW_TOKENS else None


def _extract_model_catalog(
    payload: Any,
    model_names: list[str] | tuple[str, ...],
) -> tuple[dict[str, ReasoningSupport], dict[str, int]]:
    wanted = {name for name in model_names if name}
    records = payload.get("data") if isinstance(payload, dict) else payload
    if not isinstance(records, list):
        return {}, {}
    reasoning: dict[str, ReasoningSupport] = {}
    context_windows: dict[str, int] = {}
    for record in records:
        if not isinstance(record, dict):
            continue
        name = _model_name_from_record(record)
        if name not in wanted:
            continue
        support = _reasoning_from_catalog_record(record)
        if support is not None:
            reasoning[name] = support
        context_length = _context_length_from_catalog_record(record)
        if context_length is not None:
            context_windows[name] = context_length
    return reasoning, context_windows


def _is_excluded_model_name(model_name: str, patterns: Sequence[str]) -> bool:
    normalized = model_name.strip().lower()
    return any(fnmatchcase(normalized, pattern) for pattern in patterns)


def _filter_model_names(model_names: Sequence[str], patterns: Sequence[str]) -> tuple[str, ...]:
    return tuple(dict.fromkeys(name for name in model_names if name and not _is_excluded_model_name(name, patterns)))


def _discover_models(base_url: str, api_key: str, timeout: float = 20.0, models_url: str | None = None) -> tuple[str, ...]:
    resolved_url = (models_url or f"{base_url.rstrip('/')}/models").rstrip("/")
    headers = {
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost:8000",
        "X-Title": "rag-avatar",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        response = httpx.get(resolved_url, headers=headers, timeout=timeout)
        response.raise_for_status()
        return tuple(dict.fromkeys(name for name in _extract_model_names(response.json()) if name))
    except Exception as exc:
        raise RuntimeError(f"Could not discover models from {resolved_url}: {exc}") from exc


def _discover_model_context_windows(
    base_url: str,
    api_key: str,
    model_names: list[str] | tuple[str, ...],
    timeout: float = 20.0,
    model_info_url: str | None = None,
) -> dict[str, int]:
    resolved_url = (model_info_url or f"{base_url.rstrip('/')}/model/info").rstrip("/")
    headers = {
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost:8000",
        "X-Title": "rag-avatar",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        response = httpx.get(resolved_url, headers=headers, timeout=timeout)
        response.raise_for_status()
        return _extract_model_context_windows(response.json(), model_names)
    except Exception as exc:
        raise RuntimeError(f"Could not discover model context windows from {resolved_url}: {exc}") from exc


def _discover_model_catalog(
    base_url: str,
    api_key: str,
    model_names: list[str] | tuple[str, ...],
    timeout: float = 20.0,
    models_url: str | None = None,
) -> tuple[dict[str, ReasoningSupport], dict[str, int]]:
    resolved_url = (models_url or f"{base_url.rstrip('/')}/models").rstrip("/")
    headers = {
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost:8000",
        "X-Title": "rag-avatar",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        response = httpx.get(resolved_url, headers=headers, timeout=timeout)
        response.raise_for_status()
        return _extract_model_catalog(response.json(), model_names)
    except Exception as exc:
        raise RuntimeError(f"Could not read the model catalogue from {resolved_url}: {exc}") from exc


def _discovery_cache_key(provider_id: str, base_url: str, endpoint_url: str | None) -> str:
    return "|".join([provider_id, base_url.strip().rstrip("/"), (endpoint_url or "").strip().rstrip("/")])


def _models_cache_ttl_seconds(env: dict[str, str], entry: ProviderEntry) -> float:
    if entry.models_cache_ttl_seconds is not None:
        return entry.models_cache_ttl_seconds
    return _parse_float(env.get("LLM_MODELS_CACHE_TTL_SECONDS"), _DEFAULT_MODELS_CACHE_TTL_SECONDS)


def _discover_models_cached(
    provider_id: str,
    base_url: str,
    api_key: str,
    models_url: str | None,
    ttl_seconds: float,
    force_refresh: bool,
) -> ModelDiscoveryCacheEntry:
    cache_key = _discovery_cache_key(provider_id, base_url, models_url)
    cached = _model_discovery_cache.get(cache_key)
    now = time.time()
    if cached and not force_refresh and now - cached.refreshed_at < ttl_seconds:
        return cached

    try:
        models = _discover_models(base_url, api_key, models_url=models_url)
        entry = ModelDiscoveryCacheEntry(models=models, refreshed_at=now)
        _model_discovery_cache[cache_key] = entry
        return entry
    except RuntimeError as exc:
        logger.debug("%s", exc)
        if cached:
            return ModelDiscoveryCacheEntry(models=cached.models, refreshed_at=cached.refreshed_at, error=str(exc))
        return ModelDiscoveryCacheEntry(models=(), refreshed_at=now, error=str(exc))


def _discover_model_context_windows_cached(
    provider_id: str,
    base_url: str,
    api_key: str,
    model_names: list[str] | tuple[str, ...],
    model_info_url: str | None,
    ttl_seconds: float,
    force_refresh: bool,
) -> ModelContextDiscoveryCacheEntry:
    cache_key = _discovery_cache_key(provider_id, base_url, model_info_url)
    cached = _model_context_discovery_cache.get(cache_key)
    now = time.time()
    if cached and not force_refresh and now - cached.refreshed_at < ttl_seconds:
        return cached

    try:
        context_windows = _discover_model_context_windows(
            base_url,
            api_key,
            model_names,
            model_info_url=model_info_url,
        )
        entry = ModelContextDiscoveryCacheEntry(context_windows=context_windows, refreshed_at=now)
        _model_context_discovery_cache[cache_key] = entry
        return entry
    except RuntimeError as exc:
        logger.debug("%s", exc)
        if cached:
            return ModelContextDiscoveryCacheEntry(
                context_windows=cached.context_windows,
                refreshed_at=cached.refreshed_at,
                error=str(exc),
            )
        return ModelContextDiscoveryCacheEntry(context_windows={}, refreshed_at=now, error=str(exc))


def _discover_model_catalog_cached(
    provider_id: str,
    base_url: str,
    api_key: str,
    model_names: list[str] | tuple[str, ...],
    models_url: str | None,
    ttl_seconds: float,
    force_refresh: bool,
) -> ModelCatalogDiscoveryCacheEntry:
    cache_key = _discovery_cache_key(provider_id, base_url, models_url)
    cached = _model_catalog_discovery_cache.get(cache_key)
    now = time.time()
    if cached and not force_refresh and now - cached.refreshed_at < ttl_seconds:
        return cached

    try:
        reasoning, context_windows = _discover_model_catalog(
            base_url,
            api_key,
            model_names,
            models_url=models_url,
        )
        entry = ModelCatalogDiscoveryCacheEntry(
            reasoning=reasoning,
            context_windows=context_windows,
            refreshed_at=now,
        )
        _model_catalog_discovery_cache[cache_key] = entry
        return entry
    except RuntimeError as exc:
        logger.debug("%s", exc)
        if cached:
            return ModelCatalogDiscoveryCacheEntry(
                reasoning=cached.reasoning,
                context_windows=cached.context_windows,
                refreshed_at=cached.refreshed_at,
                error=str(exc),
            )
        return ModelCatalogDiscoveryCacheEntry(
            reasoning={},
            context_windows={},
            refreshed_at=now,
            error=str(exc),
        )


def clear_model_discovery_cache() -> None:
    _model_discovery_cache.clear()
    _model_context_discovery_cache.clear()
    _model_catalog_discovery_cache.clear()


def _clamped_context_windows(discovered: dict[str, int], ceiling: int | None) -> dict[str, int]:
    """Discovered windows, held under a ceiling.

    A published `context_length` is the model's capacity, not a budget: several
    OpenRouter models advertise a million tokens. Nothing here would spend it —
    the output budget is a fixed setting and the input side is bounded by
    `top_k` chunks — but the number reaches the browser as the working context
    window, and a window nothing can fill turns trimming off and misreports how
    full the prompt is. So the provider default doubles as a ceiling: discovery
    can only ever tell us a model is *smaller* than we assumed, which is the
    case that was silently over-packing. Raise `max_context_window` on the
    provider in the instance config to actually use the bigger windows.
    """

    if not ceiling:
        return dict(discovered)
    return {model: min(tokens, ceiling) for model, tokens in discovered.items()}


def configured_provider_entries() -> tuple[ProviderEntry, ...]:
    """The active instance config's `[[providers]]`."""

    from app.instance import instance_config

    return instance_config().providers


def load_provider_configs(
    entries: Sequence[ProviderEntry] | None = None,
    env: dict[str, str] | None = None,
    force_model_refresh: bool = False,
) -> list[LLMProviderConfig]:
    resolved_env = load_env_values() if env is None else env
    resolved_entries = configured_provider_entries() if entries is None else entries
    return [_load_provider(entry, resolved_env, force_model_refresh) for entry in resolved_entries]


def warn_missing_api_keys(
    entries: Sequence[ProviderEntry] | None = None,
    env: dict[str, str] | None = None,
) -> list[str]:
    """Log a warning for each provider whose `api_key_env` is not set; return their ids.

    Called once at startup, so a missing key shows in the log then and not only
    when a user's first question to that provider fails. The app still starts.
    """

    resolved_env = load_env_values() if env is None else env
    resolved_entries = configured_provider_entries() if entries is None else entries
    missing: list[str] = []
    for entry in resolved_entries:
        if entry.api_key_env and not resolved_env.get(entry.api_key_env, "").strip():
            logger.warning(
                "Provider %s has no API key: %s is not set in .env",
                entry.id,
                entry.api_key_env,
            )
            missing.append(entry.id)
    return missing


def _load_provider(entry: ProviderEntry, env: dict[str, str], force_model_refresh: bool) -> LLMProviderConfig:
    provider_id = entry.id
    base_url = entry.base_url
    api_key = env.get(entry.api_key_env, "").strip() if entry.api_key_env else ""
    default_model = entry.default_model
    excluded = entry.exclude_models
    static_models = _filter_model_names([model.id for model in entry.models], excluded)
    declared_public = _filter_model_names([model.id for model in entry.models if model.public], excluded)
    models_url = entry.models_url or None
    model_info_url = entry.model_info_url or None
    cache_ttl_seconds = _models_cache_ttl_seconds(env, entry)

    if entry.discover_models and base_url:
        discovery_entry = _discover_models_cached(
            provider_id,
            base_url,
            api_key,
            models_url,
            cache_ttl_seconds,
            force_model_refresh,
        )
        discovered_models = _filter_model_names(discovery_entry.models, excluded)
    else:
        discovered_models = ()

    model_presets = discovered_models or static_models
    default_excluded = _is_excluded_model_name(default_model, excluded)
    if not discovered_models and default_model and not default_excluded and default_model not in model_presets:
        model_presets = (default_model, *model_presets)
    if entry.all_models_public:
        public_models = model_presets
    elif not declared_public and default_model and not default_excluded:
        public_models = (default_model,)
    else:
        public_models = tuple(model for model in declared_public if model in model_presets)
    resolved_default_model = default_model if default_model in model_presets else (model_presets[0] if model_presets else "")
    if default_model and default_model != resolved_default_model:
        logger.warning(
            "Provider %s: default_model %r is not among its models; using %r instead.",
            provider_id,
            default_model,
            resolved_default_model,
        )
    resolved_model_presets = tuple(dict.fromkeys(model_presets))
    default_context_window_tokens = entry.context_window
    context_window_ceiling = entry.max_context_window or default_context_window_tokens
    declared_windows = {model.id: model.context_window for model in entry.models if model.context_window}
    resolved_model_context_windows = {
        model: declared_windows[model] for model in resolved_model_presets if model in declared_windows
    }
    if base_url and resolved_model_presets and model_info_url:
        context_discovery_entry = _discover_model_context_windows_cached(
            provider_id,
            base_url,
            api_key,
            resolved_model_presets,
            model_info_url,
            cache_ttl_seconds,
            force_model_refresh,
        )
        resolved_model_context_windows.update(
            _clamped_context_windows(context_discovery_entry.context_windows, context_window_ceiling)
        )

    # Every declared model, listed or not: an admin may type one in by hand.
    resolved_model_reasoning = {model.id: model.reasoning for model in entry.models if model.reasoning}
    if base_url and resolved_model_presets and entry.discover_catalog:
        catalog_entry = _discover_model_catalog_cached(
            provider_id,
            base_url,
            api_key,
            resolved_model_presets,
            models_url,
            cache_ttl_seconds,
            force_model_refresh,
        )
        # Unlike context windows, a hand-written declaration wins here.
        # Discovery is a convenience; the instance config is where a probe of
        # what the model *actually did* gets recorded, and that has to be able
        # to correct a catalogue that is wrong or behind.
        for model, support in catalog_entry.reasoning.items():
            resolved_model_reasoning.setdefault(model, support)
        resolved_model_context_windows.update(
            _clamped_context_windows(catalog_entry.context_windows, context_window_ceiling)
        )

    if default_context_window_tokens:
        resolved_model_context_windows = {
            model: resolved_model_context_windows.get(model, default_context_window_tokens)
            for model in resolved_model_presets
        }
    # Declared windows of models outside the list, for a model typed in by hand.
    for model, tokens in declared_windows.items():
        resolved_model_context_windows.setdefault(model, tokens)

    return LLMProviderConfig(
        id=provider_id,
        label=entry.name,
        base_url=base_url,
        api_key=api_key,
        default_model=resolved_default_model,
        public_models=public_models,
        model_presets=resolved_model_presets,
        supports_streaming=entry.streaming,
        api_key_label=entry.api_key_label,
        discover_models=entry.discover_models,
        models_url=models_url,
        model_context_windows=resolved_model_context_windows,
        model_reasoning=resolved_model_reasoning,
        default_context_window_tokens=default_context_window_tokens,
        reasoning_default=entry.reasoning,
        curated_model_filter=entry.curated_model_filter,
        model_display_names={model.id: model.display_name for model in entry.models if model.display_name},
    )


def provider_concurrency_limits(entries: Sequence[ProviderEntry] | None = None) -> dict[str, int]:
    """``max_concurrency`` per provider base URL, for providers that set one.

    Read from the instance config, without model discovery: the limit is about
    the endpoint, not its models. Left out or zero means no cap.
    """

    resolved_entries = configured_provider_entries() if entries is None else entries
    return {
        entry.base_url.rstrip("/"): entry.max_concurrency
        for entry in resolved_entries
        if entry.max_concurrency > 0
    }


def provider_stream_usage_urls(entries: Sequence[ProviderEntry] | None = None) -> set[str]:
    """Base URLs of the providers with ``stream_usage``, read from the instance config."""

    resolved_entries = configured_provider_entries() if entries is None else entries
    return {entry.base_url.rstrip("/") for entry in resolved_entries if entry.stream_usage}


def available_llm_providers(
    entries: Sequence[ProviderEntry] | None = None,
    env: dict[str, str] | None = None,
    force_model_refresh: bool = False,
) -> list[dict[str, Any]]:
    return [provider.to_dict() for provider in load_provider_configs(entries, env, force_model_refresh)]


def resolve_llm_provider(
    provider_id: str | None,
    providers: list[LLMProviderConfig] | list[dict[str, Any]] | None = None,
    base_url: str | None = None,
) -> str:
    provider_list = providers or load_provider_configs()
    normalized_id = _normalize_provider_id(provider_id)
    if normalized_id:
        for provider in provider_list:
            if _normalize_provider_id(str(provider["id"] if isinstance(provider, dict) else provider.id)) == normalized_id:
                return normalized_id

    resolved_base_url = (base_url or "").strip().rstrip("/")
    if resolved_base_url:
        for provider in provider_list:
            provider_base_url = (provider["base_url"] if isinstance(provider, dict) else provider.base_url).strip().rstrip("/")
            if provider_base_url and provider_base_url == resolved_base_url:
                return _normalize_provider_id(str(provider["id"] if isinstance(provider, dict) else provider.id))

    if provider_list:
        first = provider_list[0]
        return _normalize_provider_id(str(first["id"] if isinstance(first, dict) else first.id))
    raise RuntimeError("No LLM providers are configured.")


def _provider_record(
    provider_id: str | None = None,
    providers: list[LLMProviderConfig] | list[dict[str, Any]] | None = None,
    base_url: str | None = None,
) -> LLMProviderConfig | dict[str, Any]:
    provider_list = providers or load_provider_configs()
    resolved_id = resolve_llm_provider(provider_id, provider_list, base_url)
    for provider in provider_list:
        provider_key = provider["id"] if isinstance(provider, dict) else provider.id
        if _normalize_provider_id(str(provider_key)) == resolved_id:
            return provider
    raise RuntimeError(f"LLM provider '{resolved_id}' was not found.")


def provider_preset(
    provider_id: str | None = None,
    providers: list[LLMProviderConfig] | list[dict[str, Any]] | None = None,
    base_url: str | None = None,
) -> dict[str, Any]:
    provider = _provider_record(provider_id, providers, base_url)
    return provider if isinstance(provider, dict) else provider.to_dict()


def provider_models(
    provider_id: str | None = None,
    providers: list[LLMProviderConfig] | list[dict[str, Any]] | None = None,
    base_url: str | None = None,
) -> list[str]:
    return list(provider_preset(provider_id, providers, base_url)["model_presets"])


def provider_default_model(
    provider_id: str | None = None,
    providers: list[LLMProviderConfig] | list[dict[str, Any]] | None = None,
    base_url: str | None = None,
) -> str:
    return str(provider_preset(provider_id, providers, base_url)["default_model"])


def provider_public_models(
    provider_id: str | None = None,
    providers: list[LLMProviderConfig] | list[dict[str, Any]] | None = None,
    base_url: str | None = None,
) -> list[str]:
    return list(provider_preset(provider_id, providers, base_url)["public_models"])


def provider_api_key(
    provider_id: str | None = None,
    providers: list[LLMProviderConfig] | list[dict[str, Any]] | None = None,
    base_url: str | None = None,
) -> str:
    provider = _provider_record(provider_id, providers, base_url)
    if isinstance(provider, LLMProviderConfig):
        return provider.api_key

    api_key = str(provider.get("api_key") or "")
    if api_key:
        return api_key

    # Public provider dicts intentionally omit secrets. Fall back to a fresh
    # private config lookup so backend calls can still use server-side keys.
    private_provider = _provider_record(provider_id, load_provider_configs(), base_url)
    return private_provider.api_key if isinstance(private_provider, LLMProviderConfig) else str(private_provider.get("api_key") or "")
