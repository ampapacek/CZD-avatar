import os
import re
from functools import lru_cache
from pathlib import Path

from dotenv import dotenv_values
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration loaded from environment variables and .env."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    admin_password: str = Field(default="", alias="ADMIN_PASSWORD")
    llm_models_cache_ttl_seconds: int = Field(default=172800, alias="LLM_MODELS_CACHE_TTL_SECONDS")
    # How often a background task re-fetches the provider model lists and the
    # retrievers' live collections; 0 turns it off (startup discovery still runs).
    discovery_refresh_interval_seconds: float = Field(
        default=86400, ge=0, alias="DISCOVERY_REFRESH_INTERVAL_SECONDS"
    )
    llm_timeout_seconds: float = Field(default=180.0, gt=0, alias="LLM_TIMEOUT_SECONDS")
    # Warming sends several requests at once, and a provider that queues them
    # sends nothing until a request's turn comes.
    cache_warm_llm_timeout_seconds: float = Field(default=600.0, gt=0, alias="CACHE_WARM_LLM_TIMEOUT_SECONDS")

    context_window_tokens: int = Field(default=32768, alias="CONTEXT_WINDOW_TOKENS")
    output_token_budget_short: int = Field(default=384, alias="OUTPUT_TOKEN_BUDGET_SHORT")
    output_token_budget_medium: int = Field(default=768, alias="OUTPUT_TOKEN_BUDGET_MEDIUM")
    output_token_budget_long: int = Field(default=1024, alias="OUTPUT_TOKEN_BUDGET_LONG")
    min_prompt_chunks: int = Field(default=3, alias="MIN_PROMPT_CHUNKS")
    token_budget_safety_margin: float = Field(default=0.10, alias="TOKEN_BUDGET_SAFETY_MARGIN")
    # Upper bound for the adaptive compaction threshold. The effective trigger
    # is the smaller of this value and 250 + 25% of the usable input budget.
    conversation_summary_trigger_tokens: int = Field(
        default=8000,
        alias="CONVERSATION_SUMMARY_TRIGGER_TOKENS",
    )
    # Maximum individual messages kept verbatim after compaction. Complete
    # user/assistant turns are preferred, so the default preserves three turns.
    conversation_recent_messages: int = Field(
        default=6,
        ge=2,
        alias="CONVERSATION_RECENT_MESSAGES",
    )
    # A token-light conversation is compacted after this many uploaded
    # messages even if it has not reached the adaptive token threshold.
    conversation_summary_trigger_messages: int = Field(
        default=16,
        ge=2,
        alias="CONVERSATION_SUMMARY_TRIGGER_MESSAGES",
    )
    # Query rewriting is useful for short follow-ups such as "And what happened
    # next?". A long message already carries substantial search context, while
    # sending it through another LLM call adds latency and duplicates the input.
    conversation_query_rewrite_max_tokens: int = Field(
        default=1024,
        ge=1,
        alias="CONVERSATION_QUERY_REWRITE_MAX_TOKENS",
    )

    # The TOML file listing this server's WPs, built-in prompts, collections and
    # questions (see instance.example.toml). Required: the app will not start
    # without it.
    instance_config_path: Path | None = Field(default=None, alias="INSTANCE_CONFIG_PATH")
    prompt_presets_path: Path = Field(default=Path("data/prompt_presets.json"), alias="PROMPT_PRESETS_PATH")
    shared_history_path: Path = Field(default=Path("data/shared_history.json"), alias="SHARED_HISTORY_PATH")
    placeholders_path: Path = Field(default=Path("data/placeholders.json"), alias="PLACEHOLDERS_PATH")
    lindat_translation_base_url: str = Field(
        default="https://lindat.cz/services/translation/api/v2/models",
        alias="LINDAT_TRANSLATION_BASE_URL",
    )
    query_transform_timeout: float = Field(default=15.0, alias="QUERY_TRANSFORM_TIMEOUT")

    # User accounts. Off by default: the app then behaves exactly as without them.
    auth_enabled: bool = Field(default=False, alias="AUTH_ENABLED")
    auth_db_path: Path = Field(default=Path("data/users.sqlite3"), alias="AUTH_DB_PATH")
    # Used until an admin picks a mode in the app; that choice is kept in the database.
    auth_registration_mode: str = Field(default="approval", alias="AUTH_REGISTRATION_MODE")
    auth_session_days: float = Field(default=30, gt=0, alias="AUTH_SESSION_DAYS")
    # Browsers keep Secure cookies off plain http, except on localhost. Turn this
    # off only for a test server reached over plain http.
    auth_cookie_secure: bool = Field(default=True, alias="AUTH_COOKIE_SECURE")
    auth_cookie_name: str = Field(default="czd_session", alias="AUTH_COOKIE_NAME")
    # /chat, /chat/stream, /retrieve and /retrieve/stream per user and Prague
    # calendar day; an answer served from the answer cache does not count.
    # Admins are not limited; 0 turns the limit off.
    user_daily_request_limit: int = Field(default=100, ge=0, alias="USER_DAILY_REQUEST_LIMIT")
    # History kept on the server per account (when the user picks "na serveru").
    # A save that would go over either limit is refused; nothing old is dropped.
    user_history_max_entries: int = Field(default=2000, ge=1, alias="USER_HISTORY_MAX_ENTRIES")
    user_history_max_mb: float = Field(default=50, gt=0, alias="USER_HISTORY_MAX_MB")

    # Finished first-turn answers of /chat/stream, replayed for an identical
    # request instead of calling the LLM again (see app/chat/answer_cache.py).
    answer_cache_enabled: bool = Field(default=True, alias="ANSWER_CACHE_ENABLED")
    answer_cache_path: Path = Field(default=Path("data/answer_cache.sqlite3"), alias="ANSWER_CACHE_PATH")
    answer_cache_ttl_days: float = Field(default=14, gt=0, alias="ANSWER_CACHE_TTL_DAYS")
    answer_cache_max_entries: int = Field(default=10_000, ge=1, alias="ANSWER_CACHE_MAX_ENTRIES")

    analytics_enabled: bool = Field(default=True, alias="ANALYTICS_ENABLED")
    analytics_dir: Path = Field(default=Path("logs/events"), alias="ANALYTICS_DIR")
    analytics_instance_id: str = Field(default="czd-avatar", alias="ANALYTICS_INSTANCE_ID")

@lru_cache
def load_env_values() -> dict[str, str]:
    # For this local prototype, prefer explicit .env values over exported shell
    # variables so changing .env has the effect users expect.
    env_path = Path(".env")
    if env_path.exists():
        return {key: value for key, value in dotenv_values(env_path).items() if value is not None}
    return {}


@lru_cache
def get_settings() -> Settings:
    return Settings(**load_env_values())


# Settings that moved to the instance config. Left in `.env` they would be
# ignored silently, so the app refuses to start instead.
_RETIRED_PROVIDER_VARIABLE = re.compile(
    r"^LLM_PROVIDER_[A-Z0-9_]+_(NAME|BASE_URL|DEFAULT_MODEL|PUBLIC_MODELS|MODELS|MODELS_URL|MODEL_INFO_URL"
    r"|DISCOVER_MODELS|DISCOVER_CATALOG|SUPPORTS_STREAMING|API_KEY_LABEL|MODELS_CACHE_TTL_SECONDS|MAX_CONCURRENCY)$"
)
_RETIRED_VARIABLES = {"LLM_PROVIDER", "LLM_PROVIDERS", "MODEL_METADATA_PATH", "APP_TITLE"}
RETIRED_MODEL_METADATA_FILE = Path("data/models.json")


def retired_configuration(env: dict[str, str] | None = None) -> list[str]:
    """What `.env` (or the environment) or the data directory still holds of
    the configuration that moved to the instance config."""

    values = {**os.environ, **load_env_values()} if env is None else env
    names = sorted(name for name in values if name in _RETIRED_VARIABLES or _RETIRED_PROVIDER_VARIABLE.match(name))
    problems = []
    if names:
        problems.append(
            f"{', '.join(names)} moved to the instance config (app_title, default_provider, [[providers]]); "
            "remove them from .env. Only the API keys stay there, named by each provider's api_key_env."
        )
    if RETIRED_MODEL_METADATA_FILE.exists():
        problems.append(
            f"{RETIRED_MODEL_METADATA_FILE} is no longer read: move its models into [[providers.models]] "
            "of the instance config, then delete the file."
        )
    return problems
