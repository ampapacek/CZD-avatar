# Configuration and LLM providers

A server is configured in two places:

- **`.env`** holds secrets and deployment settings: API keys, credentials, the admin password, timeouts, paths. Copy `.env.example` to `.env`; it lists every variable with a comment.
- **The instance config** (a TOML file named by `INSTANCE_CONFIG_PATH`) says what the server offers: the LLM providers and their models, the retrievers, the reranker, the work packages (WPs) with their prompts, collections and prepared questions, and the page title. Start from `instance.example.toml`, which documents every key; see [Instance config](prompts.md#instance-config).

Run commands from the repository root. Restart the app after changing either file.

## `.env` variables

A value in the project `.env` takes precedence over an exported shell variable of the same name.

- `INSTANCE_CONFIG_PATH` (required): the instance config file, usually `data/instances/<server>.toml` (gitignored).
- The provider API keys, under the names that the providers' `api_key_env` give (`.env.example` uses `LLM_GATEWAY_API_KEY` and `OPENROUTER_API_KEY`). They are read from `.env` only. At startup the app logs a warning for each provider whose key is not set.
- `MSEARCH_USERNAME`, `MSEARCH_PASSWORD`: the usual names of the mSearch credentials. Any names work, as long as the retriever's `username_env` / `password_env` name them. They are read from `.env` first, then from the environment.
- `ADMIN_PASSWORD`: the shared admin password (see [Model access and the admin password](#model-access-and-the-admin-password)).
- `LLM_TIMEOUT_SECONDS` (default 180): the longest wait for the next piece of a model reply, including the first one. `CACHE_WARM_LLM_TIMEOUT_SECONDS` (default 600) replaces it for warming the answer cache, whose parallel requests a provider may queue.
- `DISCOVERY_REFRESH_INTERVAL_SECONDS` (default 86400, one day; `0` discovers only at startup) and `LLM_MODELS_CACHE_TTL_SECONDS` (default 172800): see [Model discovery](#model-discovery).
- Token budget defaults: `CONTEXT_WINDOW_TOKENS` (default 32768, the window assumed for a model whose provider declares none), `OUTPUT_TOKEN_BUDGET_SHORT`, `OUTPUT_TOKEN_BUDGET_MEDIUM`, `OUTPUT_TOKEN_BUDGET_LONG` (384, 768, 1024), `MIN_PROMPT_CHUNKS` (3), `TOKEN_BUDGET_SAFETY_MARGIN` (0.10). The browser can override them per user.
- Conversations: `CONVERSATION_SUMMARY_TRIGGER_TOKENS` (8000), `CONVERSATION_SUMMARY_TRIGGER_MESSAGES` (16), `CONVERSATION_RECENT_MESSAGES` (6), `CONVERSATION_QUERY_REWRITE_MAX_TOKENS` (1024); `.env.example` explains them.
- `QUERY_TRANSFORM_TIMEOUT` (default 15 seconds) and `LINDAT_TRANSLATION_BASE_URL`: the translation service used by query transformations (see [Query transformation](prompts.md#query-transformation)).
- `PROMPT_PRESETS_PATH`, `PLACEHOLDERS_PATH`, `SHARED_HISTORY_PATH`: the files of shared prompts, placeholders and history (defaults under `data/`, gitignored; they may be absent).
- `AUTH_ENABLED`, `AUTH_DB_PATH`, `AUTH_REGISTRATION_MODE`, `AUTH_SESSION_DAYS`, `AUTH_COOKIE_SECURE`, `AUTH_COOKIE_NAME`, `USER_DAILY_REQUEST_LIMIT`, `USER_HISTORY_MAX_ENTRIES`, `USER_HISTORY_MAX_MB`: see [User accounts](accounts.md#setup).
- `ANSWER_CACHE_ENABLED` (default `true`), `ANSWER_CACHE_PATH` (default `data/answer_cache.sqlite3`), `ANSWER_CACHE_TTL_DAYS` (default 14), `ANSWER_CACHE_MAX_ENTRIES` (default 10000): see [Answer cache](architecture.md#answer-cache).
- `ANALYTICS_ENABLED` (default `true`), `ANALYTICS_DIR` (default `logs/events`), `ANALYTICS_INSTANCE_ID` (default `czd-avatar`): see [Usage analytics](analytics.md).

## LLM providers

Answers are generated through OpenAI-compatible chat-completions APIs. Each provider is a `[[providers]]` table in the instance config. Only its API key stays in `.env`: the provider names the variable that holds it (`api_key_env = "LLM_GATEWAY_API_KEY"`). The code knows no specific provider; everything that differs between services is an option of the provider.

Each provider has:

- a stable `id` (a-z, 0-9, `_`), which saved settings, the answer cache and a WP's `allowed_providers` refer to; a display `name`; a `base_url`
- `api_key_env` and an optional `api_key_label` for the UI
- a `default_model`. The top-level `default_provider` picks the provider the UI selects first (default: the first table). If the default model is not among the provider's models, the app logs a warning and uses the first listed model.
- its model list: `discover_models = true` reads it from `models_url` or `<base_url>/models`; the `[[providers.models]]` entries are the list when discovery is off or fails
- which models are public, that is usable without admin access: `all_models_public = true`, or `public = true` on single model entries; with neither, only the default model
- `exclude_models`: glob patterns (case-insensitive) of model ids that are never offered, such as embedding or helper models a gateway lists
- `streaming` (default `true`) and `models_cache_ttl_seconds` (default `LLM_MODELS_CACHE_TTL_SECONDS`)
- `max_concurrency` (optional): the most requests in flight per API key. A request over it waits for a free slot, up to the LLM timeout, instead of being refused with a 429 by a gateway that limits parallel requests. Counted per uvicorn worker process.
- `curated_model_filter = true`: the UI shows a compact "newest per family" list by default (see [Curated model list](#curated-model-list))
- metadata the provider does not publish (see [Reasoning and context metadata](#reasoning-and-context-metadata))

When discovery works, the discovered models are the list and the declared entries only add metadata, so stale model ids do not appear. With `all_models_public`, every listed model is public.

A provider's model list can usually be checked with:

```bash
curl -H "Authorization: Bearer $TOKEN" https://llm.example.org/api/models | jq ".data[].id"
```

### Model discovery

Model lists and the retrievers' live collections (mSearch) are fetched at startup and again in the background every `DISCOVERY_REFRESH_INTERVAL_SECONDS`. A failed refresh keeps the previous lists. `LLM_MODELS_CACHE_TTL_SECONDS` and an mSearch retriever's `collections_cache_ttl_seconds` (both default 172800) are a fallback for when that refresh keeps failing; keep them longer than the refresh interval. Requests that arrive while the startup discovery is still running wait for it.

`Obnovit modely a kolekce` in Settings (`POST /llm-providers/refresh`) re-fetches both lists at once, at most once a minute for the whole server; within that minute it returns the cached lists. Provider API keys are never sent to the browser.

### Model access and the admin password

Without admin access only the public models of the selected provider are offered, and the server refuses other models unless the request carries the user's own API key: the server's key pays for public models only.

`ADMIN_PASSWORD` is a shared password. Entered in the browser (Settings › `API a přístup` › `Admin přístup`), it unlocks the full model list and allows changing or deleting shared prompts, placeholders and history items that another browser created. Creating shared items needs no password. With user accounts on, a logged-in admin has the same rights without the password ([User accounts](accounts.md)). A request with a JSON body carries the password in its `admin_password` field, a `GET` or `DELETE` in the `X-Admin-Password` header; a password in the URL is refused (400), since URLs end up in access logs.

Wrong guesses are counted for the whole server: after 10 different wrong values within 10 minutes, the shared password is refused (HTTP 429) for the next 10 minutes, even when correct. The password is only checked when a request needs it (a locked model, someone else's shared item, `/unlock`), so chats with public models keep working meanwhile. Without accounts there is no per-client identity, so someone guessing can keep the password blocked for everyone; logged-in admin accounts are not affected. Use a long random value.

### Own API keys and a custom provider

In Settings › `API a přístup` a user can enter their own API key for a configured provider, or a custom OpenAI-compatible provider with its own base URL and key. Keys stay in the browser and travel only with the user's requests.

Because the server calls a custom URL itself, a base URL that is not a configured provider's must be `https` and resolve only to public addresses (no localhost, private, link-local or cloud metadata addresses), and non-ASCII host names must be given in their `xn--` form. The key check against such a URL reports only the HTTP status, never the response body. A server key is only ever sent to its own provider's URL.

### Curated model list

With `curated_model_filter = true`, the unlocked selector shows a compact list by default: the latest version of GPT, Gemini, Claude Sonnet/Haiku and DeepSeek within each variant, recognised by the `vendor/model` naming of aggregator catalogues such as OpenRouter. GPT mini/nano, Sol/Luna/Astra/Terra, GPT-OSS sizes, Gemini Pro/Flash/Flash Lite, Claude Sonnet/Haiku and DeepSeek Pro/Flash/reasoning stay separate choices; generic DeepSeek V-series models share the Pro slot. Of equal versions, stable beats preview and an unpinned route beats a dated snapshot; a newer preview can replace an older stable version. Batch and free variants, GPT models with the `-pro` suffix, image and audio models, Codex and unfamiliar naming schemes are left out of this view. Public models and the current selection stay visible.

`Zobrazit v seznamu všechny modely` shows the full allowed list for the current page session; it never unlocks non-public models. This is a display filter based on names, not a claim that a newer model is better. Providers without the flag are not affected.

### Reasoning and context metadata

What a provider does not publish about its models is declared in the instance config: per model in `[[providers.models]]` (`context_window`, `reasoning`, `display_name`), and per provider as the fallback (`context_window`, `max_context_window`, `reasoning`). The same model id can be declared differently at two providers. A declared model that discovery does not list keeps its metadata, for a model an admin types in by hand. An invalid declaration stops the app with a message.

- **Reasoning** (`param`, `efforts`, `default`, `mandatory`, and `note` for humans) can also be discovered from the provider's own catalogue with `discover_catalog = true` (OpenRouter's `/models` format). A declaration beats discovery. Nothing is sent for a model that neither declares. `mandatory = true` with no `efforts` means the model always reasons and cannot be steered: no control is offered and no parameter is sent, but the trace is still shown. A mandatory model cannot list `none` or `off`; the loader drops them.
- **The effort sent when the user does not choose** is derived unless `default` is declared: a mandatory model gets the cheapest level it accepts, an optional one gets nothing, so users who never asked for reasoning do not get it.
- **Context windows** are discovered from a LiteLLM-style `model_info_url` (`model_info.context_size`) or from the `context_length` of a `discover_catalog` catalogue. A discovered size is capped at the provider's `max_context_window` (default: its `context_window`), so discovery can only reveal that a model is smaller than assumed; the window is used to pack the prompt, and a very large one would turn trimming off.
- Gateways may ignore the reasoning parameter silently or reject a level the model does not take, so it is worth checking per model what actually happens and writing the result in the model's `note`.

## Retrievers and the reranker

Where passages come from is set in the instance config, not in `.env`:

- `[[retrievers]]`: one table per retriever, with a stable `id`, a `type` (`msearch` or `local`) and the type's own settings. An mSearch retriever needs `base_url` and the *names* of the variables that hold its credentials (`username_env = "MSEARCH_USERNAME"`, `password_env = "MSEARCH_PASSWORD"`). Missing credentials make the first search fail, not the start.
- `[retrieval]`: `top_k`, the number of passages an answer gets when the request does not say (default 10).
- `[reranker]`: optional. Without it nothing is reranked. With it, `model` is required; `weight`, `candidates`, `max_length`, `batch_size` and `device` are optional.
- Each WP collection names its retriever (`retriever`) and, for mSearch, the collection's id there (`remote_id`).

A local retriever needs the `local` extra and the reranker the `rerank` extra (see [Retrieval](retrieval.md)). The app refuses to start when the config uses one whose extra is not installed, and says which command to run.

## Limits on shared items

Shared history, prompts and placeholders can be saved by anyone who can reach the app, so their size is limited: one item as stored (1 MB, 200 kB, 50 kB; a larger one is refused with 413; a note edit counts the whole item) and the whole file (50 MB, 10 MB, 5 MB; 409 above). An owner id is at most 128 characters. The limits are constants in the routers in `app/api/` (`SHARED_HISTORY_LIMITS`, `PROMPT_PRESET_LIMITS`, `PLACEHOLDER_LIMITS`). There is no per-browser count, since the browser makes up its own id.

## Old `.env` provider variables

The providers, the default provider, the page title and the model metadata used to be set in `.env` (`LLM_PROVIDERS`, `LLM_PROVIDER_<ID>_*`, `LLM_PROVIDER`, `APP_TITLE`, `MODEL_METADATA_PATH`) and in `data/models.json`. The app refuses to start while any of them is still there and names what to remove. To convert:

- Each provider becomes a `[[providers]]` table; `LLM_PROVIDER_<ID>_API_KEY` may stay in `.env`, named by `api_key_env`. `LLM_PROVIDER_<ID>_MAX_CONCURRENCY` becomes `max_concurrency`.
- `LLM_PROVIDER` becomes `default_provider`, `APP_TITLE` becomes `app_title`.
- `MODELS` and the `models` entries of `data/models.json` become `[[providers.models]]`; `PUBLIC_MODELS=*` becomes `all_models_public = true`, a listed public model gets `public = true`; `provider_defaults` become the provider's `context_window`, `max_context_window` and `reasoning`.
- What used to be recognised by provider id or URL is now explicit: `model_info_url`, `discover_catalog = true`, `curated_model_filter = true`, `exclude_models` and a model's `display_name`.
