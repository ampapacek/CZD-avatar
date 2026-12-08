# Configuration and LLM providers

Run commands from the repository root. Copy `.env.example` to `.env` and configure access before starting the app. The project `.env` takes precedence over exported shell variables.

## LLM Providers

Generation uses OpenAI-compatible chat-completions APIs. The providers are `[[providers]]` tables in the instance config (`INSTANCE_CONFIG_PATH`); `instance.example.toml` documents every key. Only the API key stays in `.env`: a provider names the variable that holds it (`api_key_env = "LLM_GATEWAY_API_KEY"`). The code knows no specific provider; everything that differs between services is an option of the provider.

Each provider has:

- a stable `id` (a-z, 0-9, `_`), referred to by saved settings, the answer cache and a WP's `allowed_providers`; a display `name`; a `base_url`
- `api_key_env` and an optional `api_key_label` for the UI
- a `default_model`; `default_provider` at the top level picks the provider the UI selects first (default: the first table)
- its model list: `discover_models = true` reads it from `models_url` or `<base_url>/models`; the `[[providers.models]]` entries are the list when discovery is off or fails
- which models are public (usable without the admin unlock): `all_models_public = true`, or `public = true` on single model entries; with neither, only the default model
- `exclude_models`: glob patterns (case-insensitive) of model ids never offered, such as embedding or helper models a gateway lists
- `streaming` (default `true`) and `models_cache_ttl_seconds` (default `LLM_MODELS_CACHE_TTL_SECONDS`)
- `max_concurrency` (optional): a cap on requests in flight per API key. A request over it waits for a free slot, up to the LLM timeout, instead of being sent and refused with a 429 by a gateway that limits parallel requests. Counted per uvicorn worker process
- `curated_model_filter = true`: the UI shows a compact "newest per family" list by default (below)
- metadata the provider does not publish, see [Reasoning and context metadata](#reasoning-and-context-metadata)

When `discover_models = true`, discovered models are authoritative; the declared entries are only the fallback, so stale model ids do not appear while discovery works. With `all_models_public`, every resolved model is public: all discovered ones, or the declared ones plus the default model when discovery fails.

Discovered model lists and the retrievers' live collections (mSearch) are fetched at startup and re-fetched in the background every `DISCOVERY_REFRESH_INTERVAL_SECONDS` (default `86400`, one day), so warm requests can use cached lists. Requests during startup prewarming can still wait for discovery. A failed refresh keeps the previous lists. `LLM_MODELS_CACHE_TTL_SECONDS` and an mSearch retriever's `collections_cache_ttl_seconds` (both default `172800`) are the request-side fallback for when that refresh keeps failing; the Settings dialog also has an `Obnovit seznam modelů` button that forces an immediate server-side refresh without exposing provider API keys to the browser.

If you also set `ADMIN_PASSWORD`, the browser can enter that shared admin password to unlock the full model list and to modify or delete shared prompt presets owned by another browser (creating a new shared prompt stays open). Without it, only the public models configured for the selected provider appear in the selector, and the server refuses other models unless the request carries the browser's own API key: the server's key pays for public models only. Creating shared prompts currently requires no admin password. A request with a JSON body carries the password in its `admin_password` field; a `DELETE` sends it in the `X-Admin-Password` header, and the server refuses an `admin_password` query parameter (400), since URLs end up in access and proxy logs.

Wrong guesses of the shared password are counted for the whole server: after 10 different wrong values within 10 minutes, the shared password is refused (HTTP 429) for the next 10 minutes, even when correct. The password is only checked when a request needs it (a locked model, someone else's shared item, `/unlock`), so chats with public models keep working while it is blocked. There is no per-client identity without accounts, so someone guessing can keep it blocked for everyone; logged-in admin accounts ([User accounts](accounts.md)) are not affected. Use a long random value. The `Obnovit modely a kolekce` button (`POST /llm-providers/refresh`) re-fetches model lists and live collections at most once a minute for the whole server; within that minute it returns the cached lists.

With `curated_model_filter = true`, the unlocked selector defaults to a compact view: latest numeric
versions of GPT, Gemini, Claude Sonnet/Haiku, and DeepSeek within each recognized
variant, recognised by the `vendor/model` naming of aggregator catalogues. GPT mini/nano, Sol/Luna/Astra/Terra, GPT-OSS sizes,
Gemini Pro/Flash/Flash Lite, Claude Sonnet/Haiku, and DeepSeek Pro/Flash/reasoning
remain separate choices. Generic DeepSeek V-series models share the Pro slot.
Equal versions prefer stable over preview and unpinned routes over dated
snapshots; newer previews can replace older stable versions. Batch/free variants,
GPT models with the `-pro` suffix, image/audio models, Codex, and unfamiliar naming schemes are omitted from this
view. Public models and the current allowed selection remain visible.
**Zobrazit v seznamu všechny modely** restores the full allowed catalogue,
including older versions and other families; it never unlocks non-public models.
The toggle applies for the current page session. This is a naming-based display
filter, not a claim that each newer model is better; discovery and model metadata
still retain the full catalogue. Providers without the flag are unaffected.

A provider's model list can usually be checked with:

```bash
curl -H "Authorization: Bearer $TOKEN" https://llm.example.org/api/models | jq ".data[].id"
```

### Moving from the `.env` provider variables

Until 2026-11 the providers were `LLM_PROVIDERS` / `LLM_PROVIDER_<ID>_*` variables, the default provider `LLM_PROVIDER`, the page title `APP_TITLE`, and model metadata a tracked `data/models.json`. The app refuses to start while any of them (or a leftover `data/models.json`, or `MODEL_METADATA_PATH`) is still there, and names what to remove. Each provider becomes a `[[providers]]` table; `LLM_PROVIDER_<ID>_API_KEY` may stay as it is, named by `api_key_env`. `MODELS` and the `models` entries of `data/models.json` become `[[providers.models]]`, `PUBLIC_MODELS=*` becomes `all_models_public = true`, a listed public model gets `public = true`, `provider_defaults` become the provider's `context_window` / `max_context_window` / `reasoning`. What used to be recognised by provider id or URL is now explicit: `model_info_url` (context sizes from a LiteLLM `/model/info`), `discover_catalog = true` (reasoning and context length from an OpenRouter-style catalogue), `curated_model_filter = true`, `exclude_models`, and a model's `display_name`.

## Retrievers and the reranker

Where snippets come from is described in the instance config (`INSTANCE_CONFIG_PATH`), not in `.env`; `instance.example.toml` documents every key:

- `[[retrievers]]`: one table per retriever, with a stable `id`, a `type` (`msearch` or `local`) and the type's own settings. An mSearch retriever needs `base_url` and the *names* of the variables that hold its credentials (`username_env = "MSEARCH_USERNAME"`, `password_env = "MSEARCH_PASSWORD"`); the variables themselves are looked up in `.env` first, then in the environment. Missing credentials make the first search fail, not the start.
- `[retrieval]`: `top_k`, the number of snippets an answer gets when the request does not say (default 10).
- `[reranker]`: optional. Without it nothing is reranked and the UI shows no reranking; with it, `model` is required and `weight`, `candidates`, `max_length`, `batch_size`, `device` are optional.
- Each WP collection names its retriever (`retriever`) and, for mSearch, the collection id there (`remote_id`). A WP offers local retrieval when one of its collections is on a local retriever.

A local retriever needs `uv sync --extra local`, the reranker `uv sync --extra rerank` (see [Retrieval](retrieval.md)). The app refuses to start when the config names one whose extra is not installed, and says which command to run.

## Configuration

`.env` holds secrets and deployment settings; what the server offers is in the instance config. Every `.env` variable:

- `INSTANCE_CONFIG_PATH` (required): the TOML file listing this server's LLM providers and their models, retrievers, WPs, built-in prompts, collections, prepared questions and page title (`app_title`). Start from `instance.example.toml`; see [Instance config](prompts.md#instance-config).
- The provider API keys, under whatever names the providers' `api_key_env` give (`.env.example` uses `LLM_GATEWAY_API_KEY`, `OPENROUTER_API_KEY`)
- `MSEARCH_USERNAME`, `MSEARCH_PASSWORD`: the usual names of the mSearch credentials; any names work, as long as the retriever's `username_env` / `password_env` name them
- `ADMIN_PASSWORD`: the shared admin password (above)
- `LLM_MODELS_CACHE_TTL_SECONDS` (default 172800): request-side fallback TTL of discovered model lists
- `DISCOVERY_REFRESH_INTERVAL_SECONDS` (default 86400; `0` runs discovery at startup only)
- `LLM_TIMEOUT_SECONDS` (default 180) is the longest wait for the next piece of a model reply, including the first one; `CACHE_WARM_LLM_TIMEOUT_SECONDS` (default 600) replaces it for warming in the Cache dialog, whose parallel requests a provider may queue
- Token budget defaults: `CONTEXT_WINDOW_TOKENS` (default 32768, the window assumed for a model whose provider declares none), `OUTPUT_TOKEN_BUDGET_SHORT`, `OUTPUT_TOKEN_BUDGET_MEDIUM`, `OUTPUT_TOKEN_BUDGET_LONG` (384, 768, 1024), `MIN_PROMPT_CHUNKS` (3), `TOKEN_BUDGET_SAFETY_MARGIN` (0.10)
- Conversations: `CONVERSATION_SUMMARY_TRIGGER_TOKENS` (8000), `CONVERSATION_SUMMARY_TRIGGER_MESSAGES` (16), `CONVERSATION_RECENT_MESSAGES` (6), `CONVERSATION_QUERY_REWRITE_MAX_TOKENS` (1024); see `.env.example`
- `QUERY_TRANSFORM_TIMEOUT` (default 15) and `LINDAT_TRANSLATION_BASE_URL`: the query translation service
- `PROMPT_PRESETS_PATH`, `PLACEHOLDERS_PATH`, `SHARED_HISTORY_PATH` (gitignored mutable files; may be absent)
- `AUTH_ENABLED`, `AUTH_DB_PATH`, `AUTH_REGISTRATION_MODE`, `AUTH_SESSION_DAYS`, `AUTH_COOKIE_SECURE`, `AUTH_COOKIE_NAME`, `USER_DAILY_REQUEST_LIMIT`, `USER_HISTORY_MAX_ENTRIES`, `USER_HISTORY_MAX_MB` (see [User accounts](accounts.md))
- `ANSWER_CACHE_ENABLED` (default `true`), `ANSWER_CACHE_PATH` (default `data/answer_cache.sqlite3`, gitignored), `ANSWER_CACHE_TTL_DAYS` (default 14), `ANSWER_CACHE_MAX_ENTRIES` (default 10000); see [Answer cache](architecture.md#answer-cache)
- `ANALYTICS_ENABLED` (default `true`), `ANALYTICS_DIR` (default `logs/events`), `ANALYTICS_INSTANCE_ID` (default `czd-avatar`): the usage log

Shared history, prompt presets and placeholders are saved by anyone who can reach the app, so their routers in `app/api/` limit them (`SHARED_HISTORY_LIMITS`, `PROMPT_PRESET_LIMITS`, `PLACEHOLDER_LIMITS`): the size of one item as it is stored, indented and including its owner id (1 MB, 200 kB, 50 kB; 413 above; a note edit counts the whole item) and the size of the whole file (50 MB, 10 MB, 5 MB; 409 above). The owner id itself is at most 128 characters. There is no per-browser count: the browser makes up its own id, so a script would just use new ones. The file size is checked before the write lock, so parallel saves can overshoot it slightly.

## Discovery implementation and diagnostics

Model and collection discovery run at startup and in `_discovery_loop` in `app/main.py`. Forced provider fetching runs outside `_provider_state_lock` (`app/api/deps.py`), because `/settings` takes that lock on every call. Keep `LLM_MODELS_CACHE_TTL_SECONDS` and the retrievers' `collections_cache_ttl_seconds` longer than the refresh interval; they are request-side fallback TTLs. `/llm-providers/refresh` forces both lists immediately.

The browser's `LLM API` panel can override the LLM base URL and key for the session. A base URL that is not one of the configured providers' must be `https` and resolve only to public addresses (no localhost, private, link-local or metadata addresses), because the server calls it itself. httpx resolves the name again when it connects, so a DNS server that answers differently the second time (DNS rebinding) can still make the server open a connection to an internal address; https stops it there, since an internal host cannot present a valid certificate for that name, so nothing is sent or read. Only probing for open internal ports remains. Non-ASCII host names are refused (use the `xn--` form), because the check and httpx would convert them differently. The key check against such a URL reports only the HTTP status, never the upstream body. A server key is only ever sent to its own provider's URL; a request to another URL without a browser key goes without one. If credentials appear inconsistent, check the key fingerprint in startup logs; never print the key. The project `.env` intentionally takes precedence over exported environment variables.

## Reasoning and context metadata

- What a provider does not publish about its models is declared in the instance config: per model in `[[providers.models]]` (`context_window`, `reasoning`, `display_name`), and per provider as the fallback (`context_window`, `max_context_window`, `reasoning`). The declarations belong to the provider, so the same model id can be declared differently at two providers. A declared model that discovery does not list still keeps its metadata, for a model an admin types in by hand. An invalid declaration stops the app with a message.
- Reasoning (`param`, `efforts`, `default`, `mandatory`, human-only `note`) is also discovered from the provider's own catalogue when `discover_catalog = true` (OpenRouter's `/models` format). A declaration beats discovery, because it is where a probe of what the model actually did gets recorded. Nothing is sent for a model neither declares. An empty/absent `efforts` list with `mandatory = true` is the "reasons anyway, cannot be steered" case: no control is offered, no parameter is sent, the trace is still shown collapsed. `mandatory` and a `none`/`off` effort contradict each other and the loader strips the switch — a gpt-oss-120b route shipped both and 400ed on every answer.
- The effort sent when nobody touches the selector is derived, not declared: `mandatory` → the cheapest level the model accepts, optional → nothing at all (`ReasoningSupport.effective_default`). Lowering a mandatory model changes only how much it thinks; sending a level to an optional one changes whether it thinks, which would silently alter answers for users who never asked. Declare `default` only to overrule that. A model that accepts only `none`/`high` is why the derivation is not a blanket "low".
- Context windows are discovered from two kinds of endpoint: a LiteLLM-style `model_info_url` (`model_info.context_size`), and the `context_length` of a `discover_catalog` catalogue, read in the same request as its reasoning metadata. A discovered length is clamped to the provider's `context_window` (raise `max_context_window` to lift it) — it is a capacity, not a budget, and a 1M-token window reaching the browser as the working window turns trimming off. The clamp means discovery can only ever say a model is *smaller* than the provider default assumed, which is the case that was over-packing.
- Gateways may drop the reasoning parameter silently (all levels return a byte-identical trace) or reject a level the model does not take with a 400, so vocabularies are probed per model and the probe is written in the model's `note`.
