"""The ``[[providers]]`` tables of the instance config: the LLM providers this
server offers and what is known about their models.

Only the API key stays in ``.env``; a provider names the variable that holds it
(``api_key_env``). The code knows no specific provider: every behaviour that
differs between services (where context sizes are published, whether the
catalogue describes reasoning, which models to hide, the curated model filter in
the UI) is an option here.

A provider's ``[[providers.models]]`` entries are its static model list (used
when discovery is off or fails) and the metadata the provider does not publish:
context window, reasoning support, a display name.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from app.llm.model_metadata import MIN_CONTEXT_WINDOW_TOKENS, ReasoningSupport, parse_reasoning


class ProviderConfigError(ValueError):
    """A ``[[providers]]`` table is invalid."""


@dataclass(frozen=True, slots=True)
class ModelEntry:
    """One ``[[providers.models]]`` table."""

    id: str
    # Offered without the admin unlock.
    public: bool = False
    # Shown instead of the shortened model id.
    display_name: str = ""
    context_window: int | None = None
    reasoning: ReasoningSupport | None = None


@dataclass(frozen=True, slots=True)
class ProviderEntry:
    """One ``[[providers]]`` table."""

    id: str
    name: str
    base_url: str
    # Name of the `.env` variable that holds the API key. Empty: no key.
    api_key_env: str = ""
    api_key_label: str = "API key"
    default_model: str = ""
    # Every listed model is public, not only the ones marked `public`.
    all_models_public: bool = False
    streaming: bool = True
    # Ask for token counts in a streamed answer (`stream_options`), for a
    # provider that sends them only on request.
    stream_usage: bool = False
    # Read the model list from `models_url` (default `<base_url>/models`).
    discover_models: bool = False
    models_url: str = ""
    # A LiteLLM-style `/model/info` endpoint that publishes context sizes.
    model_info_url: str = ""
    # The `/models` catalogue publishes reasoning support and context length
    # per model (OpenRouter's format).
    discover_catalog: bool = False
    # The UI offers its curated "newest model per family" filter.
    curated_model_filter: bool = False
    # None: LLM_MODELS_CACHE_TTL_SECONDS.
    models_cache_ttl_seconds: float | None = None
    # Most requests in flight per API key; one over it waits for a free slot.
    # 0: no cap.
    max_concurrency: int = 0
    # Glob patterns (case-insensitive) of model ids never offered.
    exclude_models: tuple[str, ...] = ()
    # Fallback for models without their own `context_window`.
    context_window: int | None = None
    # The largest window a discovered value may set. None: `context_window`.
    max_context_window: int | None = None
    # Fallback for models without their own `reasoning`.
    reasoning: ReasoningSupport | None = None
    models: tuple[ModelEntry, ...] = ()

    def model(self, model_id: str) -> ModelEntry | None:
        return next((entry for entry in self.models if entry.id == model_id), None)


_PROVIDER_KEYS = {
    "id",
    "name",
    "base_url",
    "api_key_env",
    "api_key_label",
    "default_model",
    "all_models_public",
    "streaming",
    "stream_usage",
    "discover_models",
    "models_url",
    "model_info_url",
    "discover_catalog",
    "curated_model_filter",
    "models_cache_ttl_seconds",
    "max_concurrency",
    "exclude_models",
    "context_window",
    "max_context_window",
    "reasoning",
    "models",
}
_PROVIDER_ID = re.compile(r"[a-z0-9_]+")
_MODEL_KEYS = {"id", "public", "display_name", "context_window", "reasoning"}


def parse_providers(raw: Any) -> tuple[ProviderEntry, ...]:
    """The ``providers`` list of the instance config; raise ProviderConfigError."""

    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise ProviderConfigError("providers must be a list of [[providers]] tables.")
    providers = tuple(_parse_provider(item, index) for index, item in enumerate(raw))
    _check_unique([provider.id for provider in providers], "provider id")
    return providers


def _parse_provider(raw: Any, index: int) -> ProviderEntry:
    where = f"providers[{index}]"
    if not isinstance(raw, dict):
        raise ProviderConfigError(f"{where} must be a table.")
    provider_id = _string(raw, "id", where)
    if not provider_id:
        raise ProviderConfigError(f"{where} needs a non-empty 'id'.")
    if not _PROVIDER_ID.fullmatch(provider_id):
        raise ProviderConfigError(f"{where} id '{provider_id}' may use only a-z, 0-9 and _.")
    where = f"provider {provider_id}"
    _check_keys(raw, _PROVIDER_KEYS, where)
    base_url = _string(raw, "base_url", where)
    if not base_url:
        raise ProviderConfigError(f"{where} needs a non-empty 'base_url'.")
    raw_models = raw.get("models", [])
    if not isinstance(raw_models, list):
        raise ProviderConfigError(f"{where} models must be a list of [[providers.models]] tables.")
    models = tuple(_parse_model(item, f"{where} models[{i}]") for i, item in enumerate(raw_models))
    _check_unique([model.id for model in models], f"model id in {where}")
    ttl = raw.get("models_cache_ttl_seconds")
    if ttl is not None and (not _is_number(ttl) or ttl < 0):
        raise ProviderConfigError(f"{where} 'models_cache_ttl_seconds' must be a number, 0 or more.")
    max_concurrency = raw.get("max_concurrency", 0)
    if not isinstance(max_concurrency, int) or isinstance(max_concurrency, bool) or max_concurrency < 0:
        raise ProviderConfigError(f"{where} 'max_concurrency' must be a whole number, 0 or more.")
    exclude = raw.get("exclude_models", [])
    if not isinstance(exclude, list) or not all(isinstance(item, str) and item.strip() for item in exclude):
        raise ProviderConfigError(f"{where} 'exclude_models' must be a list of non-empty strings.")
    return ProviderEntry(
        id=provider_id,
        name=_string(raw, "name", where) or provider_id,
        base_url=base_url,
        api_key_env=_string(raw, "api_key_env", where),
        api_key_label=_string(raw, "api_key_label", where) or "API key",
        default_model=_string(raw, "default_model", where),
        all_models_public=_bool(raw, "all_models_public", where, False),
        streaming=_bool(raw, "streaming", where, True),
        stream_usage=_bool(raw, "stream_usage", where, False),
        discover_models=_bool(raw, "discover_models", where, False),
        models_url=_string(raw, "models_url", where),
        model_info_url=_string(raw, "model_info_url", where),
        discover_catalog=_bool(raw, "discover_catalog", where, False),
        curated_model_filter=_bool(raw, "curated_model_filter", where, False),
        models_cache_ttl_seconds=float(ttl) if ttl is not None else None,
        max_concurrency=max_concurrency,
        exclude_models=tuple(item.strip().lower() for item in exclude),
        context_window=_context_window(raw, "context_window", where),
        max_context_window=_context_window(raw, "max_context_window", where),
        reasoning=_reasoning(raw, where),
        models=models,
    )


def _parse_model(raw: Any, where: str) -> ModelEntry:
    if not isinstance(raw, dict):
        raise ProviderConfigError(f"{where} must be a table.")
    model_id = _string(raw, "id", where)
    if not model_id:
        raise ProviderConfigError(f"{where} needs a non-empty 'id'.")
    where = f"{where.rsplit(' ', 1)[0]} model {model_id}"
    _check_keys(raw, _MODEL_KEYS, where)
    return ModelEntry(
        id=model_id,
        public=_bool(raw, "public", where, False),
        display_name=_string(raw, "display_name", where),
        context_window=_context_window(raw, "context_window", where),
        reasoning=_reasoning(raw, where),
    )


def _reasoning(raw: dict[str, Any], where: str) -> ReasoningSupport | None:
    if "reasoning" not in raw:
        return None
    try:
        return parse_reasoning(raw["reasoning"], where)
    except ValueError as exc:
        raise ProviderConfigError(f"{where} reasoning: {exc}") from None


def _context_window(raw: dict[str, Any], key: str, where: str) -> int | None:
    value = raw.get(key)
    if value is None:
        return None
    if not isinstance(value, int) or isinstance(value, bool) or value < MIN_CONTEXT_WINDOW_TOKENS:
        raise ProviderConfigError(f"{where} '{key}' must be a whole number of at least {MIN_CONTEXT_WINDOW_TOKENS}.")
    return value


def _string(raw: dict[str, Any], key: str, where: str) -> str:
    value = raw.get(key, "")
    if not isinstance(value, str):
        raise ProviderConfigError(f"{where} '{key}' must be a string.")
    return value.strip()


def _bool(raw: dict[str, Any], key: str, where: str, default: bool) -> bool:
    value = raw.get(key, default)
    if not isinstance(value, bool):
        raise ProviderConfigError(f"{where} '{key}' must be true or false.")
    return value


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _check_keys(raw: dict[str, Any], allowed: set[str], where: str) -> None:
    unknown = sorted(set(raw) - allowed)
    if unknown:
        raise ProviderConfigError(f"{where}: unknown key(s) {', '.join(unknown)}.")


def _check_unique(values: list[str], what: str) -> None:
    seen: set[str] = set()
    for value in values:
        if value in seen:
            raise ProviderConfigError(f"duplicate {what} '{value}'.")
        seen.add(value)
