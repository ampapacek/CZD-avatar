# Architecture and development

CZD-avatar uses FastAPI for orchestration, hosted mSearch for the supported retrieval workflow, and OpenAI-compatible chat completions for generation. The frontend combines static UI code with bundled ES modules.

The Python package and some internal identifiers use `rag-avatar`.

## API

Selected API endpoints (the complete schema is available at `/docs` when the app is running):

- `GET /health`
- `GET /settings`
- `GET /questions/random` (per-WP; the WP's `questions` from the instance config, see [Random Questions](prompts.md#random-questions))
- `GET /questions` (per-WP prepared-question list)
- `POST /llm-providers/refresh`
- `GET /prompt-presets`
- `POST /prompt-presets`
- `DELETE /prompt-presets/{preset_id}`
- `GET /placeholders`
- `POST /placeholders`
- `DELETE /placeholders/{name}`
- `POST /unlock`
- `POST /retrieve`
- `POST /chat`
- `POST /chat/stream`
- `/auth/*`, `/me/*` (the user's own history) and `/admin/*` when `AUTH_ENABLED` is on (see [User accounts](accounts.md))

Example `/chat` body. Parameter placeholders (e.g. `length`, `custom_instructions`) travel as a generic `selections` map; `placeholder_defs` carries the frontend's fully-resolved effective definitions for the placeholders the selected prompt uses (so the server substitutes exactly what the browser configured):

```json
{
  "question": "Jaký byl význam husitských válek?",
  "wp_id": "WP1-historie",
  "retrieval": {"retriever": "msearch", "top_k": 10, "options": {"min_relative_score": 0.3}},
  "selections": {
    "length": "medium",
    "custom_instructions": "Focus mainly on causes and consequences."
  },
  "placeholder_defs": {
    "length": {
      "label": "Délka",
      "kind": "select",
      "default": "medium",
      "options": [
        {"name": "short", "label": "Krátká", "text": "Odpověz stručně."},
        {"name": "medium", "label": "Střední", "text": "Odpověz středně dlouze."},
        {"name": "long", "label": "Dlouhá", "text": "Odpověz podrobněji."}
      ]
    }
  }
}
```

`selections` and `placeholder_defs` may be omitted; the server then falls back to the shared `data/placeholders.json` overlay and the `DEFAULT_PLACEHOLDERS` code floor.

`retrieval` may be left out: the WP's default collection, its retriever's defaults (see [Retrieval](retrieval.md#how-retrieval-is-wired)). `"use_sources": false` ("Bez zdrojů") turns retrieval off, the same as `"retrieval": {"top_k": 0}`; the prompt is built as usual with an empty-context note in `{retrieved_snippets}` (see [Answering without sources](prompts.md#answering-without-sources)).

## Ask A Question

From the browser, try a Czech-history question such as:

- `Jaký byl význam husitských válek?`
- `Co znamenalo Pražské jaro?`

From the CLI:

```bash
uv run python scripts/ask.py "Jaký byl význam husitských válek?"
```

`ask.py` and `batch_answers.py` answer in-process through the same turn as `/chat`: the server's default provider, model and prompts, and the answer cache when it is on (`--no-cache` generates again and replaces the entry). They need the same `.env` and instance config as the server, but not a running one.

Optional controls. Parameter placeholders are set generically with `--selection name=value` (repeatable); `--length` is a shortcut for `--selection length=value`:

```bash
uv run python scripts/ask.py "Co znamenala bitva na Bílé hoře pro české země?" \
  --length long \
  --selection custom_instructions="Zaměř se na příčiny a důsledky."
```

## Frontend Development

The deployed app serves committed static JavaScript and does not need Node.js. When changing any module under `frontend/`, install the development dependencies and rebuild the browser bundle locally:

```bash
npm ci
npm test
npm run build
```

ES modules and focused tests live under `frontend/`; the entry point is `frontend/bundle.js` and the generated bundle is `app/static/avatar.bundle.js`. Rebuild and include the bundle with frontend source changes.

The app can be adapted to any topic, but this is not fully configuration-driven yet. When creating a new avatar/domain, check and update the default prompts, random-question file, frontend labels, collection asset paths, example questions, and any collection-specific helper scripts. Collections and prompts are already selectable within WPs. Making instance specialization fully configuration-driven remains future work.

## Tests

```bash
uv sync --group dev
uv run pytest
npm ci
npm test
```

The Python tests never read `.env`: `tests/conftest.py` gives them a fixed fake provider, so they behave the same on every machine and never see real API keys. GitHub Actions (`.github/workflows/tests.yml`) runs both suites on every push and pull request from a clean checkout, without torch and without any gitignored file, and fails when `app/static/avatar.bundle.js` was not rebuilt after a change under `frontend/`.

## Possible extensions

- Improve token counting with the selected model's tokenizer where available.
- Add richer metadata extraction for document collections.
- Add evaluation sets and automated citation-grounding checks.
- Move remaining domain-specific prompts, labels, and assets into instance configuration.

## Repository layout

- `app/main.py` — the app wiring: middleware, routers, static files, startup discovery, lifespan
- `app/api/` — one thin router per area: `pages.py`, `settings.py` (`/settings`, provider refresh, questions), `prompt_presets.py`, `query_transform.py`, `shared_history.py`, `placeholders.py`, `retrieval.py` (`/retrieve`), `chat.py` (`/chat`, `/chat/stream`), `answer_cache.py` (the admin Cache dialog and warming), `accounts.py` (`/auth/*`, `/admin/*`, `/me/*`). What several routers share is in `deps.py`: settings, the instance load, the pipeline, the stores, the LLM provider state, admin and ownership checks, the answer cache, the SSE encoder. Routers read it as `deps.<name>`, so a test patches it in one place
- `app/config.py`, `app/models.py`, `app/logging_config.py`
- `app/accounts.py`, `app/auth.py` — optional user accounts: the account database, login gate, daily request limit, shared-item ownership ([User accounts](accounts.md))
- `app/llm/` — `client.py` (the OpenAI-compatible client), `config.py` (the `[[providers]]` tables of the instance config), `providers.py` (the configured providers with their discovered model lists, context sizes and reasoning support, and the API key from `.env`), `model_metadata.py` (reasoning support and its parsing)
- `app/chat/` — the chat turn. `turn.py` produces a turn as a stream of events (`status`, `preliminary_sources`, `rerank_progress`, `sources`, `reasoning`, `token`, `keepalive`, `done`, `error`): `run_turn` does what is shared around any way of answering (resolving the LLM, answer cache, daily quota, policy checks, analytics, turning a failure into an `error` event), and an *answer strategy* produces the sources and the answer. `answer_with_retrieval` is the only strategy; a different workflow is another function with the same signature, and may send `status` as often as it needs. `/chat/stream` and cache warming serialize the events to SSE (`chat_events` in `app/api/chat.py`); `/chat` and the scripts read the same events to the end with `collect_turn` and return the `done` payload (`answer_chat` in `app/api/chat.py`), so there is one implementation of a turn. An `error` event carries its HTTP status outside the payload: a stream never sends it, `/chat` answers with it. Around it: `request.py` (the LLM to call, retrieval parameters, placeholders), `policy.py` (which WPs, retrievers, collections and providers may be combined), `conversation.py` (what of the conversation goes into the prompt, and its rolling summary), `retrieval_query.py` (rewriting a follow-up into a standalone search query), `prompts.py`, `token_budget.py`, `answer_cleanup.py`, `query_transforms.py`, `analytics_fields.py`, `answer_cache.py` (the cache and its key), `cache_warming.py`. These modules take what they need as arguments (`TurnDeps` for the turn); `app/api/chat.py` passes the app's own (`_turn_deps`)
- `app/stores/` — saved items. `shared_history.py` has `SharedHistoryStore` and its JSON-file implementation, so routes do not know where the items are kept; `prompt_presets.py` and `placeholders.py` read and write their JSON files
- `app/retrieval/` — retrieval behind one interface: `base.py` (the `Retriever` interface, `Snippet`, `RetrievalParams`, the shared score-threshold filter), `config.py` (reading a type's config table), `registry.py` (retriever types, the retrievers built from the instance config, the extras check), `msearch.py`, `reranker.py` (the optional `[reranker]`), `links.py` (source-link rewrites), `pipeline.py` (retrieval, the baseline and reranking for a request; it also holds the LLM client), `resolve.py` (a request's `retrieval` object to the retriever, collection and complete options; the retrieval part of `/settings`), and `local/` (Qdrant + BM25, embeddings, chunking, ingestion; `local/config.py` is light, the rest needs the `local` extra). See [Retrieval](retrieval.md#how-retrieval-is-wired).
- `app/instance.py` — loads and validates the instance config (page title, LLM providers and their models, retrievers, reranker, WPs, built-in prompts, collections, questions, provider restriction); the code itself knows no specific WP or provider, a retriever's own settings are read by its type and a provider's by `app/llm/config.py`
- `instance.example.toml` — documented template for a server's instance config ([Instance config](prompts.md#instance-config))
- `app/stores/placeholders.py` — placeholder engine + `DEFAULT_PLACEHOLDERS` floor
- `app/static/` — frontend (index.html, app.js, styles.css) + the built `avatar.bundle.js`
  `/` serves index.html with `Cache-Control: no-cache` and rewrites each `static/<file>?v=...`
  to that file's content hash, so never bump the `?v=` tokens by hand.
- `frontend/` — ES modules bundled into `app/static/avatar.bundle.js` (global `Avatar`) by
  `npm run build`, each with a `*.test.js` beside it. Entry point is `frontend/bundle.js`.
  **Rebuild the bundle after editing any of them** and include it with source changes; the deployed app
  serves the built file and needs no Node.
- `scripts/` — `ingest.py`, `ask.py`, `batch_answers.py`, `download_wikipedia.py`, `users.py` (first admin, password resets), `usage_report.py`, `warm_cache.py` (pinned answers for prepared questions)
- `deploy/` — pull-based auto-deploy: `deploy.sh` run every minute by a systemd timer that `install.sh` sets up on the server, deploying whatever the `production` branch points at (see [Deployment](deployment.md)). `tests/test_deploy_script.py` drives it against a throwaway origin.
- `data/raw/` source docs · `data/processed/chunks.jsonl` · `data/qdrant/` local store (the usual paths of a local retriever; its `[[retrievers]]` entry sets them)
- `data/prompt_presets.json`, `data/placeholders.json` — shared overlays (gitignored, may be absent)
- `data/instances/*.toml` — the real per-server instance configs (gitignored; `INSTANCE_CONFIG_PATH` picks one)
- `data/collections/czech_history/` — Czech-history assets/metadata kept for the current WP1 setup

## Development conventions

- Test non-trivial changes and report what was and was not verified.
- When changing a user-visible feature (profiles, sharing, history, conversation, settings), update the Help dialog in `app/static/index.html` (`#helpDialog`).
- Rebuild `app/static/avatar.bundle.js` after editing modules under `frontend/` and include it with the source changes.
- Tests must not depend on `.env`, gitignored files, the network, or torch. Retrieval in tests goes through the in-memory `FakeRetriever` (`tests/fake_retriever.py`), which `tests/conftest.py` puts in place of the app's retrievers. Keep the heavy imports lazy: Qdrant, BM25 and the embedding model load only when the registry builds the local retriever, torch only inside `app/retrieval/local/embeddings.py` and `app/retrieval/reranker.py`. `tests/test_retriever_registry.py` fails when importing an mSearch-only app loads any of them. They come with the `local` and `rerank` extras; the tests pass without them (the local retrieval tests are skipped, and `tests/conftest.py` lets the fixture's local retriever pass the startup extras check).

## Sources, history, and conversation state

- Sources panel: retrieval order while streaming, then a flip to first-citation order when the answer finishes — but never for aborted/errored streams, retrieve-only mode, or an answer that cites nothing. The view state is a parameter of `renderSourceCards`, shared by the main, conversation and history panels: do not turn it back into a module global. The rest of the ordering, labelling and cited/uncited rules are pinned by `frontend/sources-panel.test.js`.
- History storage: with accounts on, history and conversations go to the account on the server by default, or per the user's choice to the browser or nowhere; `getHistoryEntries`/`getConversationEntries`/`saveEntryListSafely` in `app.js` route by `historyMode` (see [User accounts › History](accounts.md#history)). What follows is the browser mode, the only one without accounts.
- History: local entries live in `localStorage` with no entry-count cap; a full storage never evicts silently — the list that did not fit waits in `storagePendingSaves` (memory only) and the Úložiště dialog (`frontend/storage-usage.js`, assumed 5 MiB budget, warn at 80%, auto-open at 95% or on a failed save) asks what to free: reasoning, shared copies, oldest items, or a manual pick. The dialog's filter bar (`frontend/history-filters.js`) starts on the active WP each time it opens. Shared items carry `visibility` `listed`/`link`; `link` items are left out of `GET /shared-history` (except for their owner) but open via `?shared=<id>`, which switches to the item's WP. That is an unlisted link, not access control. A shared entry has one note: editing it anywhere (local detail, Shared tab, main-page share panel) PATCHes the server item and mirrors it into the local entry; the server keeps only the current text plus `note_edited_at`, shown as "upraveno". Sharing an already-shared entry again is skipped, not duplicated.
- Conversation compaction is rolling and token-aware: crossing either the token or the message trigger folds the older tail, the server returns `conversation_folded_message_count`, and the browser advances `conversation_compacted_through`. The single rolling summary lives on the conversation, not on each message. Compaction and prompt packing are separate decisions — lack of prompt space alone must not trigger compaction. The triggers, caps and packing order are pinned by `tests/test_conversation_compaction.py` and `tests/test_token_budget.py`.
- An upstream error body must be read *inside* the `with client.stream(...)` block (`_raise_for_status_with_body`). Once the block exits the response is closed and the body is gone, so reading it later reported httpx's "without having called `read()`" for every 4xx/5xx — a real 429 looked identical to a bad model name. `tests/test_llm_errors.py` pins it, using a one-shot iterator body because a `content=`-backed mock stays rewindable after close and would pass either way.
- `stream_generate` yields `(kind, text)` chunks, `ANSWER`, `REASONING` or `IDLE` (`app/llm/client.py`). `IDLE` has no text: it is yielded for every line that carries none (a provider's keep-alive comment, a role or usage chunk), so a stream that hears only keep-alives while the model thinks still pauses where a cancel can close it. The turn passes it on as `keepalive`, which `/chat/stream` writes as an SSE comment (`: keepalive`) and every other reader skips. Reasoning models emit the whole trace before the first answer token, so the trace streams to the browser as its own `reasoning` SSE event and the panel stays open until the answer starts. TTFT is measured from the first **answer** token — starting it on a reasoning delta would report a model as faster the longer it thinks. `stream.reasoning_text` still accumulates the trace whole for the `done` event and history.

## Answer cache

`app/chat/answer_cache.py`, used by `/chat/stream` and `/chat` (which replays a hit at once, without the pauses of a stream). A first turn (no `conversation_history`, no `conversation_summary`) asked again with the same settings is replayed from `ANSWER_CACHE_PATH` (SQLite, zlib-compressed payloads) instead of running retrieval and the LLM.

- The key is a SHA-256 of the request with every value as the pipeline will use it (`chat_key_input` in `app/chat/answer_cache.py`): provider, model and base URL as `resolve_llm_request` resolves them, the effective prompt templates, the text each placeholder renders, the WP id, the token-budget fields with an unset one replaced by its server default, the resolved retrieval (retriever, collection, `top_k`, every option with its default filled in, and the reranker's values only when it runs; nothing without sources), and the server settings behind them (`server_settings`: the budget fallbacks, the retriever's config without what does not change an answer such as credentials and timeouts, and the reranker model when it ran). So an omitted field and its default share an entry, which is what lets `scripts/warm_cache.py` warm the entries the browser hits. Changing one of those in `.env` or the instance config therefore misses instead of serving an answer made under the old value; `CACHE_VERSION` invalidates everything at once. Credentials, analytics-only fields and `bypass_cache` are left out (`KEY_EXCLUDED_FIELDS`). `tests/test_answer_cache.py` lists every `ChatRequest` field that is in the key and fails when a new field is in neither list: decide which one it belongs to.
- Model access is checked before the lookup (a hit needs the same key or password as a fresh answer) and the WP/collection policy again on a hit. A prompt with `{current_date}` misses once the date changes, which is intended.
- Only a finished, non-empty answer is stored, just before `done`; an aborted or failed stream never is. Nor is the answer of a logged-in user who chose `Neukládat` for their history (`history_storage_off` in `app/auth.py`); that user still gets hits. Cache warming always stores. Two identical requests at once both generate (no single-flight); the later one overwrites.
- A hit sends `sources`, the whole `reasoning` trace in one event, then the answer in word-sized `token` events spread over `clamp(chars / 150, 1.5 s, 10 s)`, then `done` with `cache_hit: true` and `cached_at`. Every `sources` and `done` carries `cache_hit` and `cache_key`.
- `bypass_cache: true` ("Vygenerovat znovu") skips the lookup and overwrites the entry. With accounts on, a hit does not count against the daily limit; a miss or a bypass does.
- Entries expire after `ANSWER_CACHE_TTL_DAYS` and the least recently used above `ANSWER_CACHE_MAX_ENTRIES` are dropped; pinned entries are exempt from both and stay pinned when regenerated. An entry is roughly 10–20 kB compressed. A cache error is logged and costs only a fresh answer.
- LLM query transforms are cached in the same file (table `query_transforms`, `app/api/query_transform.py`). The key holds the rendered transform prompt (template, question, instruction) and the resolved provider, model and base URL (`transform_key_input`). The transform's output varies between runs, and the answer key holds that output as `retrieval_query`, so without this cache a profile that transforms the query automatically would almost never be served a cached answer. A hit returns `cache_hit: true`; every LLM transform response carries its `cache_key`. Entries expire as answers do unless pinned, and they are stored on the same rule (not for `Neukládat`, always when warming). Without sources ("Bez zdrojů") the answer key drops a `retrieval_query` the answer does not use (`use_retrieval_query_for_answer` off), so a profile with an automatic transform and one without share the no-sources entry. Charles Translator transforms are not cached. Deleting answers in the Cache dialog leaves the transforms; `TRANSFORM_CACHE_VERSION` invalidates them all.
- `scripts/warm_cache.py` warms and pins entries: it sends first-turn requests built as the browser builds them with default settings (prepared questions or a file, × WPs, profiles, models; the WP's default collection unless `--collection` names another collection of a single WP or `__no_sources__` for "Bez zdrojů") to the running app, and pins each entry in the cache file once `done` (or a hit's `sources`) gives its key. A profile whose query transform runs automatically (`auto_transform_action`, as `pendingAutomaticQueryTransform` in `app.js`) gets its default action run first through `/query-transform`; the transform is pinned and its query goes into the request as `retrieval_query`, as the browser sends it. Without sources (`__no_sources__` or `top_k` 0) a transform that only changes the search query (`use_transformed_for_answer` off) is skipped, by the browser and the warming alike (`transform_needed`); the answer key leaves that query out, so the entry is the same. `--force` regenerates the answer but keeps the cached transform, so the answer's key stays the same. A hit is pinned without waiting for the replay; `--force` regenerates. The script pins through the cache file, not over HTTP. Run it on the server from the app's checkout, so it opens the same `ANSWER_CACHE_PATH`; it does not work with accounts on yet. Options can be kept in `data/warm_cache.json` (gitignored; see `scripts/warm_cache.example.json`). The script's requests show up in analytics as `source=api`, a hit as a cancelled turn. Requests are built in `app/chat/cache_warming.py`, shared with the Cache dialog, and queued round-robin over the models, so with `--concurrency` the parallel requests go to different models. `tests/test_warm_cache.py` checks that its requests get the browser's keys; when `buildRequestPayload` in `app.js` changes how it fills a field, update `request_body` there and that test.
- The admin Cache dialog (`Cache` button in the header, shown with admin access when `answer_cache_enabled` in `/settings`) uses `GET /answer-cache` (stats and up to 500 entries, filtered by `wp_id`, `llm_provider`, `model`, `prompt_preset_id`, `collection` (an msearch collection id, or `__no_sources__` for answers without sources), `pinned`, `stale`, `q`; with provider/model, profile and collection counts for the filter options), `GET /answer-cache/{key}` (preview, not counted as a hit), `PUT /answer-cache/{key}/pin`, `DELETE /answer-cache/{key}` and `POST /answer-cache/delete` (everything the filter matches). Access is a logged-in admin account or the shared admin password in `X-Admin-Password`. An entry is *stale* when its stored `server` settings or `cache_version` differ from the current ones: an identical request now gets another key, so it is never hit again. A changed profile prompt is not detected. The list reads summary fields with SQLite `json_extract` and never decodes payloads.
- The dialog's warming runs inside the app: `POST /answer-cache/warm` (`dry_run` only counts the requests) builds the same jobs as the script and starts a `WarmRun` (`app/chat/cache_warming.py`), worker threads (concurrency 1–20) that consume `_chat_events`, the generator behind `/chat/stream`, in-process and pin each entry. `GET /answer-cache/warm` is its progress, `POST /answer-cache/warm/cancel` drops the jobs not started yet. One run at a time (409 otherwise); it lives in process memory, so a restart ends it, and with several uvicorn workers each has its own. The workers run in a copy of the starting request's context, so an admin account unlocks the non-public models as in the browser; the shared admin password from the server settings is sent as well, as the script does.
- Delete `data/answer_cache.sqlite3` to empty the cache; `ANSWER_CACHE_ENABLED=false` turns it off. Tests run with it off (`tests/conftest.py`) and hand the app a temporary cache where they need one.
