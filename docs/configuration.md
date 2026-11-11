# Configuration and LLM providers

Run commands from the repository root. Copy `.env.example` to `.env` and configure access before starting the app. The project `.env` takes precedence over exported shell variables.

## LLM Providers

Generation uses OpenAI-compatible chat-completions APIs. You can point the app at any number of compatible providers by giving each one its own block of environment variables.

Each provider can define:

- a display name
- a base URL
- an API key
- a default model
- a static model list, or `DISCOVER_MODELS=true` to fetch models from `MODELS_URL` or the provider’s `/models` endpoint
- optional context-window discovery from `MODEL_INFO_URL` or the provider’s `/model/info` endpoint, using `model_info.context_size`
- an optional public model list for browser use without an API key
- an optional API key label for the UI

If `LLM_PROVIDER` is set, that provider is selected by default in the UI. If it is empty, the first provider in `LLM_PROVIDERS` is used.

Discovered model lists and the retrievers' live collections (mSearch) are fetched at startup and re-fetched in the background every `DISCOVERY_REFRESH_INTERVAL_SECONDS` (default `86400`, one day), so warm requests can use cached lists. Requests during startup prewarming can still wait for discovery. A failed refresh keeps the previous lists. `LLM_MODELS_CACHE_TTL_SECONDS` and an mSearch retriever's `collections_cache_ttl_seconds` (both default `172800`) are the request-side fallback for when that refresh keeps failing; the Settings dialog also has an `Obnovit seznam modelů` button that forces an immediate server-side refresh without exposing provider API keys to the browser.

If you also set `ADMIN_PASSWORD`, the browser can enter that shared admin password to unlock the full model list and to modify or delete shared prompt presets owned by another browser (creating a new shared prompt stays open). Without it, only the public models configured for the selected provider appear in the selector, and the server refuses other models unless the request carries the browser's own API key: the server's key pays for public models only. Creating shared prompts currently requires no admin password.

Wrong guesses of the shared password are counted for the whole server: after 10 different wrong values within 10 minutes, the shared password is refused (HTTP 429) for the next 10 minutes, even when correct. The password is only checked when a request needs it (a locked model, someone else's shared item, `/unlock`), so chats with public models keep working while it is blocked. There is no per-client identity without accounts, so someone guessing can keep it blocked for everyone; logged-in admin accounts ([User accounts](accounts.md)) are not affected. Use a long random value. The `Obnovit modely a kolekce` button (`POST /llm-providers/refresh`) re-fetches model lists and live collections at most once a minute for the whole server; within that minute it returns the cached lists.

Set `LLM_PROVIDER_<ID>_PUBLIC_MODELS=*` to make every resolved model for that provider public. If discovery succeeds, this means all discovered models. If discovery fails, it means the fallback configured models from `MODELS` plus `DEFAULT_MODEL`.

When `DISCOVER_MODELS=true`, discovered models are treated as authoritative. `MODELS` is used only as a fallback if discovery fails, so stale explicit model names do not appear while provider discovery is working.

The unlocked OpenRouter selector defaults to a compact view: latest numeric
versions of GPT, Gemini, Claude Sonnet/Haiku, and DeepSeek within each recognized
variant. GPT mini/nano, Sol/Luna/Astra/Terra, GPT-OSS sizes,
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
still retain the full catalogue. Other providers are unaffected.

Provider API keys go into `LLM_PROVIDER_<ID>_API_KEY`, where `<ID>` is the uppercase provider id from `LLM_PROVIDERS`. For example, `aiufal` uses `LLM_PROVIDER_AIUFAL_API_KEY`, and `openrouter` uses `LLM_PROVIDER_OPENROUTER_API_KEY`.

AI Ufal exposes models at:

```bash
curl -H "Authorization: Bearer $TOKEN" https://ai.ufal.mff.cuni.cz/api/models | jq ".data[].id"
```

OpenRouter has the same OpenAI-compatible shape and can usually list models without a key:

```bash
curl https://openrouter.ai/api/v1/models | jq ".data[].id"
```

The app filters internal/non-chat model ids matching `rag-*` and `openwebuidocs` from configured and discovered model lists.

## Retrievers and the reranker

Where snippets come from is described in the instance config (`INSTANCE_CONFIG_PATH`), not in `.env`; `instance.example.toml` documents every key:

- `[[retrievers]]`: one table per retriever, with a stable `id`, a `type` (`msearch` or `local`) and the type's own settings. An mSearch retriever needs `base_url` and the *names* of the variables that hold its credentials (`username_env = "MSEARCH_USERNAME"`, `password_env = "MSEARCH_PASSWORD"`); the variables themselves are looked up in `.env` first, then in the environment. Missing credentials make the first search fail, not the start.
- `[retrieval]`: `top_k`, the number of snippets an answer gets when the request does not say (default 10).
- `[reranker]`: optional. Without it nothing is reranked and the UI shows no reranking; with it, `model` is required and `weight`, `candidates`, `max_length`, `batch_size`, `device` are optional.
- Each WP collection names its retriever (`retriever`) and, for mSearch, the collection id there (`remote_id`). A WP offers local retrieval when one of its collections is on a local retriever.

A local retriever needs `uv sync --extra local`, the reranker `uv sync --extra rerank` (see [Retrieval](retrieval.md)). The app refuses to start when the config names one whose extra is not installed, and says which command to run.

## Configuration

Important `.env` variables:

- `INSTANCE_CONFIG_PATH` (required): the TOML file listing this server's retrievers, WPs, built-in prompts, collections and prepared questions. Start from `instance.example.toml`; see [Instance config](prompts.md#instance-config).
- `LLM_PROVIDER`
- `LLM_PROVIDERS`
- `ADMIN_PASSWORD`
- `LLM_MODELS_CACHE_TTL_SECONDS`
- `DISCOVERY_REFRESH_INTERVAL_SECONDS` (`0` runs discovery at startup only)
- `MSEARCH_USERNAME`, `MSEARCH_PASSWORD`: the usual names of the mSearch credentials; any names work, as long as the retriever's `username_env` / `password_env` name them
- `LLM_PROVIDER_<ID>_NAME`
- `LLM_PROVIDER_<ID>_BASE_URL`
- `LLM_PROVIDER_<ID>_API_KEY`
- `LLM_PROVIDER_<ID>_DEFAULT_MODEL`
- `LLM_PROVIDER_<ID>_PUBLIC_MODELS`
- `LLM_PROVIDER_<ID>_MODELS`
- `LLM_PROVIDER_<ID>_MODELS_URL`
- `LLM_PROVIDER_<ID>_MODEL_INFO_URL`
- `LLM_PROVIDER_<ID>_DISCOVER_MODELS`
- `LLM_PROVIDER_<ID>_SUPPORTS_STREAMING`
- `LLM_PROVIDER_<ID>_API_KEY_LABEL`
- `LLM_PROVIDER_<ID>_MAX_CONCURRENCY` (optional cap on requests in flight per API key; a request over it waits for a free slot up to the LLM timeout instead of being sent and refused with a 429. Counted per uvicorn worker process)
- `MODEL_METADATA_PATH` (context windows and reasoning support per model; see `data/models.json`)
- `CONTEXT_WINDOW_TOKENS`
- `OUTPUT_TOKEN_BUDGET_SHORT`
- `OUTPUT_TOKEN_BUDGET_MEDIUM`
- `OUTPUT_TOKEN_BUDGET_LONG`
- `MIN_PROMPT_CHUNKS`
- `TOKEN_BUDGET_SAFETY_MARGIN`
- `CONVERSATION_SUMMARY_TRIGGER_TOKENS`
- `CONVERSATION_SUMMARY_TRIGGER_MESSAGES`
- `CONVERSATION_RECENT_MESSAGES`
- `PROMPT_PRESETS_PATH` (gitignored mutable overlay; may be absent)
- `PLACEHOLDERS_PATH` (gitignored mutable overlay; may be absent)
- `AUTH_ENABLED`, `AUTH_DB_PATH`, `AUTH_REGISTRATION_MODE`, `AUTH_SESSION_DAYS`, `AUTH_COOKIE_SECURE`, `AUTH_COOKIE_NAME`, `USER_DAILY_REQUEST_LIMIT`, `USER_HISTORY_MAX_ENTRIES`, `USER_HISTORY_MAX_MB` (see [User accounts](accounts.md))
- `ANSWER_CACHE_ENABLED` (default `true`), `ANSWER_CACHE_PATH` (default `data/answer_cache.sqlite3`, gitignored), `ANSWER_CACHE_TTL_DAYS` (default 14), `ANSWER_CACHE_MAX_ENTRIES` (default 10000); see [Answer cache](architecture.md#answer-cache)
- `LLM_TIMEOUT_SECONDS` (default 180) is the longest wait for the next piece of a model reply, including the first one; `CACHE_WARM_LLM_TIMEOUT_SECONDS` (default 600) replaces it for warming in the Cache dialog, whose parallel requests a provider may queue

Shared history, prompt presets and placeholders are saved by anyone who can reach the app, so their routers in `app/api/` limit them (`SHARED_HISTORY_LIMITS`, `PROMPT_PRESET_LIMITS`, `PLACEHOLDER_LIMITS`): the size of one item as it is stored, indented and including its owner id (1 MB, 200 kB, 50 kB; 413 above; a note edit counts the whole item) and the size of the whole file (50 MB, 10 MB, 5 MB; 409 above). The owner id itself is at most 128 characters. There is no per-browser count: the browser makes up its own id, so a script would just use new ones. The file size is checked before the write lock, so parallel saves can overshoot it slightly.

`MODEL_METADATA_PATH` replaces the earlier `MODEL_CONTEXT_WINDOWS_PATH` and `MODEL_REASONING_PATH`. It is not just a rename: the two files merged into one, with `models` and `provider_defaults` sections and `context_window` / `max_context_window` / `reasoning` per entry. `data/models.json` documents the shape in its own `_comment`.

## Multiple-provider example

This example preserves the existing provider setup. Replace the model ids and credentials with values available to your accounts.

```env
LLM_PROVIDER=aiufal
LLM_MODELS_CACHE_TTL_SECONDS=172800
LLM_PROVIDERS=aiufal,openrouter,einfra

LLM_PROVIDER_AIUFAL_NAME=ai.ufal.mff.cuni.cz
LLM_PROVIDER_AIUFAL_BASE_URL=https://ai.ufal.mff.cuni.cz/api
LLM_PROVIDER_AIUFAL_API_KEY=your_ai_ufal_key
LLM_PROVIDER_AIUFAL_DEFAULT_MODEL=LLM1-A40.llama3.3:latest
LLM_PROVIDER_AIUFAL_PUBLIC_MODELS=*
LLM_PROVIDER_AIUFAL_DISCOVER_MODELS=true

LLM_PROVIDER_OPENROUTER_NAME=openrouter.ai
LLM_PROVIDER_OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
LLM_PROVIDER_OPENROUTER_API_KEY=your_openrouter_key
LLM_PROVIDER_OPENROUTER_DEFAULT_MODEL=openrouter/free
LLM_PROVIDER_OPENROUTER_PUBLIC_MODELS=openrouter/free
LLM_PROVIDER_OPENROUTER_DISCOVER_MODELS=true

LLM_PROVIDER_EINFRA_NAME=e-infra.cz
LLM_PROVIDER_EINFRA_BASE_URL=https://llm.ai.e-infra.cz/v1
LLM_PROVIDER_EINFRA_API_KEY=your_einfra_key
LLM_PROVIDER_EINFRA_DEFAULT_MODEL=mini
LLM_PROVIDER_EINFRA_PUBLIC_MODELS=*
LLM_PROVIDER_EINFRA_DISCOVER_MODELS=true

# Named by the mSearch retriever in the instance config.
MSEARCH_USERNAME=your_username
MSEARCH_PASSWORD=your_password
```

## Discovery implementation and diagnostics

Model and collection discovery run at startup and in `_discovery_loop` in `app/main.py`. Forced provider fetching runs outside `_provider_state_lock` (`app/api/deps.py`), because `/settings` takes that lock on every call. Keep `LLM_MODELS_CACHE_TTL_SECONDS` and the retrievers' `collections_cache_ttl_seconds` longer than the refresh interval; they are request-side fallback TTLs. `/llm-providers/refresh` forces both lists immediately.

The browser's `LLM API` panel can override the LLM base URL and key for the session. A base URL that is not one of the configured providers' must be `https` and resolve only to public addresses (no localhost, private, link-local or metadata addresses), because the server calls it itself. httpx resolves the name again when it connects, so a DNS server that answers differently the second time (DNS rebinding) can still make the server open a connection to an internal address; https stops it there, since an internal host cannot present a valid certificate for that name, so nothing is sent or read. Only probing for open internal ports remains. Non-ASCII host names are refused (use the `xn--` form), because the check and httpx would convert them differently. The key check against such a URL reports only the HTTP status, never the upstream body. A server key is only ever sent to its own provider's URL; a request to another URL without a browser key goes without one. If credentials appear inconsistent, check the key fingerprint in startup logs; never print the key. The project `.env` intentionally takes precedence over exported environment variables.

## Reasoning and context metadata

- Reasoning: declared per model in `data/models.json` (request field, effort vocabulary, default, `mandatory`, human-only `note`), and discovered from the provider's own catalogue where one publishes it — only OpenRouter's `/api/v1/models` does, so only OpenRouter is asked (`LLM_PROVIDER_<ID>_DISCOVER_CATALOG` overrides). A hand-written entry beats discovery, because it is where a probe of what the model actually did gets recorded. Nothing is sent for a model neither declares. An empty/absent `efforts` list with `mandatory: true` is the "reasons anyway, cannot be steered" case: no control is offered, no parameter is sent, the trace is still shown collapsed. `mandatory` and a `none`/`off` effort contradict each other and the loader strips the switch — gpt-oss-120b shipped both and 400ed on every answer. Add models to the JSON, never to code.
- The effort sent when nobody touches the selector is derived, not declared: `mandatory` → the cheapest level the model accepts, optional → nothing at all (`ReasoningSupport.effective_default`). Lowering a mandatory model changes only how much it thinks; sending a level to an optional one changes whether it thinks, which would silently alter answers for users who never asked. Declare `default` only to overrule that, as the four steerable mandatory GPT-OSS routes now do with `medium`. `mistral-medium-3.5` is why the derivation is not a blanket "low": it accepts only `none`/`high`.
- Context windows come from two places. e-infra publishes `model_info.context_size` at `/model/info`; OpenRouter publishes `context_length` in the same `/models` records as its reasoning metadata, so both are read in one request. A discovered length is clamped to the provider's `context_window` in `data/models.json` (raise `max_context_window` there to lift it) — it is a capacity, not a budget, and a 1M-token window reaching the browser as the working window turns trimming off. The clamp means discovery can only ever say a model is *smaller* than the provider default assumed, which is the case that was over-packing.
- Recorded probes found that the AI Ufal Open WebUI gateway **dropped** `reasoning_effort` and `reasoning` on every endpoint (`/api`, `/api/v1`, `/openai`) — probed 2026-08-22 and again 2026-08-23, when ten parameter forms including `reasoning_effort: "bogus"` all returned 200 with a byte-identical trace. Accordingly, the AI Ufal model metadata declares no effort controls. Re-probe if the gateway is upgraded. OpenRouter and e-infra both honour the parameter; e-infra rejects a level its model does not take with a 400, so its vocabularies are probed per model.
