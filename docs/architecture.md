# Architecture and development

CZD-avatar is a FastAPI app. It retrieves passages through a retriever (the hosted mSearch service, or a local index), builds a prompt and streams the answer from an OpenAI-compatible chat-completions API. The frontend is a static page (`app/static/`) plus ES modules under `frontend/` that are bundled into one script.

The Python package and some internal identifiers use the name `rag-avatar`.

## Code layout

- `app/main.py`: the app wiring: middleware, routers, static files, model and collection discovery at startup and in the background.
- `app/api/`: one router per area: `pages.py`, `settings.py` (`/settings`, provider refresh, questions), `prompt_presets.py`, `placeholders.py`, `shared_history.py`, `query_transform.py`, `retrieval.py` (`/retrieve`), `chat.py` (`/chat`, `/chat/stream`), `answer_cache.py` (the admin Cache dialog and warming), `accounts.py` (`/auth/*`, `/admin/users*`, `/admin/registration-mode`, `/me/*`), `admin_stats.py` (`/admin/stats`), `streaming.py` (serving a streamed response so that a client disconnect stops it). What several routers share is in `deps.py`: settings, the instance config, the retrieval pipeline, the LLM provider state, admin and ownership checks, the answer cache, the SSE encoder. Routers use it as `deps.<name>`, so a test can replace it in one place.
- `app/config.py` (the `.env` settings), `app/models.py` (request and response models), `app/logging_config.py`, `app/analytics.py` (writing the usage events), `app/usage_stats.py` (reading and counting them).
- `app/instance.py`: loads and validates the instance config (see [Instance config](prompts.md#instance-config)).
- `app/accounts.py`, `app/auth.py`, `app/admin_password_guard.py`: optional user accounts, the login gate and daily limit, shared-item ownership, and the limit on wrong guesses of the shared admin password ([User accounts](accounts.md)).
- `app/llm/`: `client.py` (the OpenAI-compatible client), `config.py` (the `[[providers]]` tables), `providers.py` (the configured providers with their discovered model lists, context sizes and reasoning support, and the API key from `.env`), `model_metadata.py` (reasoning support).
- `app/chat/`: one chat turn (see [How a turn runs](#how-a-turn-runs)) and what it uses: `request.py` (the LLM to call, retrieval parameters, placeholders), `policy.py` (which WPs, retrievers, collections and providers may be combined), `conversation.py` (what of a conversation goes into the prompt, and its rolling summary), `retrieval_query.py` (rewriting a follow-up into a standalone search query), `prompts.py`, `token_budget.py`, `answer_cleanup.py`, `query_transforms.py`, `analytics_fields.py`, `errors.py` (the short error message and code the browser gets), `answer_cache.py`, `cache_warming.py`.
- `app/retrieval/`: retrieval behind one interface: `base.py` (the `Retriever` interface, `Snippet`, the option descriptions, the shared score filter), `config.py`, `registry.py` (retriever types and the retrievers built from the instance config), `msearch.py`, `reranker.py` (the optional `[reranker]`), `links.py` (source-link rewrites), `pipeline.py` (retrieval and reranking for one request), `resolve.py` (a request's `retrieval` object to a retriever, collection and complete options), and `local/` (Qdrant + BM25, embeddings, chunking, ingestion). See [Retrieval](retrieval.md#how-retrieval-is-wired).
- `app/stores/`: saved items: `shared_history.py`, `prompt_presets.py`, `placeholders.py` (also the placeholder engine and the `DEFAULT_PLACEHOLDERS` defaults), `files.py` (locking and atomic replacement of their JSON files).
- `app/static/`: `index.html`, `login.html`, `styles.css` and the built bundles (`avatar.bundle.js` for the app, `login.bundle.js` for the login page) with their source maps. `/` serves `index.html` with `Cache-Control: no-cache` and replaces each `static/<file>?v=...` token with that file's content hash, so the `?v=` tokens never need editing by hand.
- `frontend/`: ES modules bundled into `app/static/` by `npm run build`. `frontend/app/` holds the page code that works with the DOM, one module per feature (see [Frontend modules](#frontend-modules)). The modules directly in `frontend/` hold the pure logic they import, with `*.test.js` files beside them.
- `scripts/`: command-line tools (see [Command-line scripts](#command-line-scripts)).
- `deploy/`: pull-based deployment (see [Deployment](deployment.md)).
- `instance.example.toml`: the documented template for an instance config.
- Gitignored runtime data: `data/instances/*.toml` (the real instance configs), `data/prompt_presets.json`, `data/placeholders.json`, `data/shared_history.json` (shared items; may be absent), `data/users.sqlite3`, `data/answer_cache.sqlite3`, `logs/`. A local retriever usually keeps its documents in `data/raw/`, its chunk catalog in `data/processed/chunks.jsonl` and its index in `data/qdrant/` (its `[[retrievers]]` entry sets the paths).

### Frontend modules

The entry points of `frontend/app/` are `main.js` (the app), `login.js` (the login page) and `admin.js` (the admin page). `main.js` only wires the features together: it calls their `init…()` functions, loads `/settings`, handles the help dialog, the theme toggle and the `?` panels, and runs the startup sequence.

Rules:

- A module does no work at import time. Its event listeners and first render go in its exported `init…()`, which `main.js` calls.
- No module imports from `main.js`.
- A value that several features assign lives in `state.js` (`appState`); a value one feature assigns stays private to or exported by its module.
- An element that several features use lives in `dom.js`; any other is looked up in its feature's module.
- Pure logic goes into `frontend/` with a test beside it.

| Modules | What they hold |
| --- | --- |
| `state.js`, `dom.js` | shared values and elements |
| `analytics.js`, `browser-id.js`, `llm-client.js` | analytics ids on every request, the browser's owner id, chat and retrieve requests with their event streams |
| `account.js`, `account-request.js` | the `Účet` tab of Settings; calls to the account endpoints |
| `wp-select.js`, `labels.js` | WP lookup, the WP selectors and switching the WP; WP and collection names |
| `retrieval-controls.js` | collections, retriever options and the no-sources mode |
| `questions.js` | prepared and random questions, the welcome state |
| `query-run.js` | a question on the main page: request payloads, the streamed run, cancel and regenerate |
| `answer-view.js`, `request-status.js` | the displayed answer and its details; rerank countdown and timing label |
| `source-cards.js`, `citations-view.js` | the source panels and cards; citation highlights and jumps |
| `query-transform.js`, `query-transform-editor.js` | the query-transform rows on the main page; their settings in a prompt profile |
| `settings-dialog.js`, `provider-settings.js` | the Settings dialog; its access and model tabs |
| `providers.js`, `token-budget-fields.js` | provider and model selectors and stored LLM settings; token budget and context window fields |
| `prompt-presets.js`, `prompt-editor.js` | loading and applying prompt profiles; editing them |
| `placeholders.js`, `placeholder-editor.js` | placeholder controls and values; editing definitions |
| `conversation.js`, `conversation-view.js`, `conversation-turn.js`, `conversation-settings-sync.js` | conversation actions; the thread view; sending a turn; per-conversation settings |
| `history.js`, `history-detail.js`, `history-data.js`, `history-mode.js` | the history list; one entry; reading and writing the lists; where history is kept |
| `sharing.js`, `shared-history.js` | sharing entries; the Shared tab and `?shared=` links |
| `browser-storage.js`, `storage-dialog.js` | writing to `localStorage`; the `Úložiště` dialog |
| `admin-access.js`, `view-as-user.js` | whether the UI treats the user as an admin and the shared password sent with requests; the admin's view as a regular user |
| `cache-admin.js` | the admin Cache dialog |
| `admin.js`, `admin-stats.js`, `admin-users.js` | the admin page (`/admin`, `app/static/admin.html` and `admin.css`): tabs; statistics; accounts |

## How a turn runs

`app/chat/turn.py` produces one chat turn as a stream of events: `status`, `preliminary_sources`, `rerank_progress`, `sources`, `reasoning`, `token`, `keepalive`, `done` and `error`.

- `run_turn` does what every way of answering shares: resolving the LLM, the answer cache, the daily limit, policy checks, analytics, and turning a failure into an `error` event. An *answer strategy* produces the sources and the answer; `answer_with_retrieval` is the only one now. Another workflow would be another function with the same signature.
- `/chat/stream` and cache warming send the events as server-sent events (SSE). `/chat` and the command-line scripts read the same events to the end (`collect_turn`) and return the `done` payload, so there is one implementation of a turn. An `error` event carries an HTTP status: a stream has already answered 200 and only sends the event, `/chat` answers with that status.
- The turn's modules take what they need as arguments (`TurnDeps`); `app/api/chat.py` passes the app's own.
- `stream_generate` in `app/llm/client.py` yields answer text, reasoning text and an empty "idle" chunk for every line without text (a provider's keep-alive, a role or usage chunk). The turn passes the idle chunk on as `keepalive`, which `/chat/stream` writes as an SSE comment, so a cancel can close a stream that only receives keep-alives. A reasoning model sends its whole reasoning trace before the answer; the trace streams as `reasoning` events. Time to first token is measured from the first answer token.

## API

The complete schema is at `/docs` while the app runs. The main endpoints:

- `GET /health`, `GET /settings` (everything the page needs: WPs, collections, providers and models, retrievers and their options, prompt defaults)
- `POST /chat`, `POST /chat/stream` (one turn; see below)
- `POST /retrieve`, `POST /retrieve/stream` (sources only, without an answer)
- `POST /query-transform` (rewrite or translate a question before retrieval; see [Query transformation](prompts.md#query-transformation))
- `GET /questions`, `GET /questions/random` (a WP's prepared questions)
- `POST /llm-providers/refresh` (re-fetch model lists and live collections)
- `GET|POST /prompt-presets`, `DELETE /prompt-presets/{id}`, `PUT|DELETE /prompt-presets/builtin-overrides/{id}`
- `GET|POST /placeholders`, `DELETE /placeholders/{name}`
- `GET|POST /shared-history`, `GET|PATCH|DELETE /shared-history/{id}`
- `POST /unlock` (check the shared admin password)
- `/answer-cache/*` (the admin Cache dialog; see [Answer cache](#answer-cache))
- `/auth/*`, `/me/*` and `/admin/*` when `AUTH_ENABLED` is on (see [User accounts](accounts.md#api))

A request without a body (`GET`, `DELETE`) sends the shared admin password in the `X-Admin-Password` header; a password in the URL is refused.

Example `/chat` body:

```json
{
  "question": "Jaký byl význam husitských válek?",
  "wp_id": "WP1-ukazka",
  "retrieval": {"retriever": "msearch-main", "top_k": 10, "options": {"min_relative_score": 0.3}},
  "selections": {
    "length": "medium",
    "custom_instructions": "Zaměř se hlavně na příčiny a důsledky."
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

- `selections` sets the parameter placeholders (`{name: value}`). `placeholder_defs` carries the browser's resolved definitions of the placeholders the prompt uses, so the server substitutes exactly what the browser configured. Both may be left out; the server then uses the shared `data/placeholders.json` and the defaults in code (see [Placeholders](prompts.md#placeholders)).
- `retrieval` may be left out: the WP's default collection with its retriever's defaults (see [Retrieval](retrieval.md#how-retrieval-is-wired)).
- `"use_sources": false` turns retrieval off, as does `"retrieval": {"top_k": 0}` (see [Answering without sources](prompts.md#answering-without-sources)).
- The prompt is the request's `system_prompt` and `user_prompt_template`. An empty or missing one is the default prompt in `app/chat/prompts.py`, not the WP's default profile; `prompt_preset_id` is only recorded (analytics, the Cache dialog).

## Command-line scripts

Run them from the repository root with `uv run python scripts/<name>.py --help` for all options.

- `ask.py "<question>"`: answers one question in-process, through the same turn as `/chat`, with the server's default provider and model and the default prompt in `app/chat/prompts.py`. It needs the same `.env` and instance config as the server, but not a running server. `--selection name=value` (repeatable) sets a placeholder, `--length` is a shortcut for `--selection length=...`, `--top-k` and `--no-sources` set retrieval, and `--no-cache` generates a new answer even when the answer cache holds one (the new one replaces it).
- `batch_answers.py --questions <file>`: the same for a file with one question per line; writes the answers and their sources to `--output`.
- `warm_cache.py`: fills and pins the answer cache (see [Warming](#warming)).
- `users.py`: creates the first admin and resets passwords ([User accounts](accounts.md#setup)).
- `usage_report.py`: summarises the usage analytics ([Usage analytics](analytics.md)).
- `ingest.py --retriever <id>`: builds a local index ([Local retrieval](retrieval.md#local-retrieval-reference)).
- `download_wikipedia.py`: downloads Czech Wikipedia pages as test data for a local index.

```bash
uv run python scripts/ask.py "Co znamenala bitva na Bílé hoře pro české země?" \
  --length long \
  --selection custom_instructions="Zaměř se na příčiny a důsledky."
```

## Development

### Tests

```bash
uv sync --group dev
uv run playwright install --only-shell chromium   # once, for the browser smoke test
uv run ruff check .
uv run pytest
npm ci
npm test
```

The Python tests never read `.env`: `tests/conftest.py` sets up a fake LLM provider, the synthetic instance config `tests/fixtures/instance.toml` and the in-memory `FakeRetriever` (`tests/fake_retriever.py`), and turns the answer cache off. They need no network, no gitignored file and no torch; the local-retrieval tests are skipped when the `local` extra is not installed.

`tests/test_browser_smoke.py` starts the app with these fakes in a scratch folder and clicks through the main paths in headless Chromium (Playwright): asking, retrieving sources only, history, a conversation, settings, the storage dialog, and with accounts on the account and answer cache dialogs. Any error in the browser console fails it. It tests the committed bundles in `app/static/`, so rebuild them before running it. Without a Playwright browser it is skipped; CI sets `REQUIRE_BROWSER_TESTS=1` so it fails there instead.

Qdrant, BM25 and the embedding model are imported only when a local retriever is built, and torch only inside `app/retrieval/local/embeddings.py` and `app/retrieval/reranker.py`. `tests/test_retriever_registry.py` fails when an mSearch-only app imports any of them.

GitHub Actions (`.github/workflows/tests.yml`) runs ruff and both test suites (the browser smoke test included) on every push and pull request, from a clean checkout without torch, and fails when the bundles in `app/static/` do not match the sources under `frontend/`.

### Frontend

The deployed app serves the committed bundles in `app/static/` and needs no Node.js. After changing a module under `frontend/`, rebuild them and commit the `*.bundle.js` and `*.bundle.js.map` files with the change:

```bash
npm ci
npm test
npm run build
```

### Adapting the app to another domain

WPs, built-in prompts, collections, prepared questions, providers and the page title come from the instance config. Some parts are still specific to the current project: the Czech UI texts and Help dialog in `app/static/index.html`, the ÚFAL logo, and the default placeholders in `app/stores/placeholders.py`.

## Implementation notes

- **Sources panel.** While an answer streams, sources are in retrieval order. When the answer finishes they are reordered by first citation; not for a stopped or failed answer, for `Pouze vyhledat zdroje`, or for an answer that cites nothing. Every place labels a source by its retrieval id (`Z3`): the answer, the `Poznámky a zdroje` list and the cards. `frontend/sources-panel.js` computes the order and visibility from a view state that each caller (main page, conversation, history) passes in; `frontend/sources-panel.test.js` pins the rules.
- **History in the browser.** Without accounts (or with the browser mode chosen) history entries and conversations live in `localStorage`, with no count limit. When the storage is full nothing is dropped silently: the list that did not fit waits in memory and the `Úložiště` dialog (`frontend/storage-usage.js`; it assumes 5 MiB, warns at 80 % and opens itself at 95 % or on a failed save) asks what to free. With accounts, see [User accounts › History](accounts.md#history).
- **Shared history.** A shared item is `listed` (in the `Sdílené` tab) or `link` (only opened through `?shared=<id>`; an unlisted link, not access control). It has one note: editing it anywhere updates the server item and the local entry; the server keeps the current text and `note_edited_at`.
- **Conversation summary.** Crossing either the token or the message trigger (see the `CONVERSATION_*` settings in `.env.example`) folds the older messages into one rolling summary kept on the conversation; the server returns how many messages it folded. Running out of prompt space alone does not trigger a summary; it only drops or trims sources. `tests/test_conversation_compaction.py` and `tests/test_token_budget.py` pin the rules.
- **Upstream errors.** An error response from the LLM provider is read inside the `client.stream(...)` block (`_raise_for_status_with_body` in `app/llm/client.py`), where its body is still available, so the error message shows the provider's reason (for example a 429 versus an unknown model). `tests/test_llm_errors.py` pins it.
- **Answer cleanup.** The prompts ask the model not to write its own closing source list, but models still do. `strip_model_source_list` (`app/chat/answer_cleanup.py`) removes it on the server and `prepareCitationMarkdown` (`frontend/citations.js`) while rendering; `tests/test_answer_cleanup.py` is the shared contract of the two.

## Answer cache

A first question (not a follow-up in a conversation) asked again with the same settings is answered from the cache instead of running retrieval and the LLM again. The cache is a SQLite file (`ANSWER_CACHE_PATH`, default `data/answer_cache.sqlite3`) and is on by default.

### For operators

- Settings in `.env`: `ANSWER_CACHE_ENABLED`, `ANSWER_CACHE_PATH`, `ANSWER_CACHE_TTL_DAYS` (default 14), `ANSWER_CACHE_MAX_ENTRIES` (default 10000; above it the least recently used entries go). Pinned entries never expire and are never dropped. An entry takes roughly 10–20 kB. Delete the file to empty the cache.
- Only a finished, non-empty answer is stored. The answers of a logged-in user who chose `Neukládat` for their history are not stored, but that user still gets cached answers. With accounts on, a cached answer does not count against the daily limit.
- A cached answer is replayed as a stream (sources, the reasoning trace, then the answer over 1.5 to 10 seconds, depending on its length) and marked as cached in the UI. `Vygenerovat znovu` (`bypass_cache: true`) generates a new answer that replaces the entry.
- Changing anything that affects an answer (provider, model, prompt, placeholder text, WP, token budget, retrieval settings, or the matching server settings in `.env` and the instance config) gives a different key, so an old answer is not served under new settings.
- The admin `Cache` dialog (header button, shown with admin access) lists, previews, pins and deletes entries, filtered by WP, provider and model, profile, collection, pinned and stale. An entry is *stale* when the server settings it was made under have changed, so it will not be hit again. A changed profile prompt is not detected. Access needs a logged-in admin account or the shared admin password.

### Warming

Warming generates and pins the answers to prepared questions in advance, as a visitor with default settings would ask them.

- In the Cache dialog (`Předgenerovat odpovědi`): `POST /answer-cache/warm` (with `dry_run` it only counts the requests) starts the run inside the app, with 1 to 20 requests at a time; `GET /answer-cache/warm` reports progress and `POST /answer-cache/warm/cancel` drops the requests not started yet. One run at a time; a restart ends it, and with several uvicorn workers each has its own. `CACHE_WARM_LLM_TIMEOUT_SECONDS` replaces the usual LLM timeout for these requests.
- From the shell: `scripts/warm_cache.py` sends the same requests to the running app over HTTP (prepared questions or a file, for chosen WPs, profiles and models, the WP's default collection or `--collection`; `__no_sources__` for answers without sources) and pins the entries in the cache file. Run it on the server from the app's checkout, so it opens the same cache file. It does not work with accounts on. Default options can be kept in `data/warm_cache.json` (gitignored; see `scripts/warm_cache.example.json`). `--force` generates the answers again. Warming requests, from the dialog or the script, appear in analytics with `source: "cache_warming"`.
- A profile whose query transformation runs automatically gets it run first, and the transformed query goes into the request, as the browser does it. Without sources a transformation that only changes the search query is skipped, by the browser and by warming alike.
- Both build their requests in `app/chat/cache_warming.py` and spread them round-robin over the models, so parallel requests go to different models. `tests/test_warm_cache.py` checks that warming produces the same keys as the browser (`buildRequestPayload` in `frontend/app/query-run.js`).

### How the key is built

- The key is a SHA-256 of the request with every value as the pipeline will use it (`chat_key_input` in `app/chat/answer_cache.py`): provider, model and base URL as resolved, the effective prompt texts, the text each placeholder renders, the WP id, the token-budget fields with defaults filled in, the resolved retrieval (retriever, collection, `top_k`, every option with its default, and the reranker's values only when it runs; nothing without sources), and the server settings behind them (the budget defaults, the retriever's config without fields that do not change an answer such as credentials and timeouts, the reranker model when it ran). An omitted field and its default therefore share an entry. `CACHE_VERSION` invalidates all entries at once.
- Left out of the key: credentials, analytics-only fields and `bypass_cache` (`KEY_EXCLUDED_FIELDS`). `tests/test_answer_cache.py` lists every `ChatRequest` field that is in the key and fails when a new field is in neither list.
- Model access is checked before the lookup (a cached answer needs the same key or password as a new one) and the WP and collection policy again on a hit. A prompt with `{current_date}` misses once the date changes.
- Two identical requests at the same time both generate; the later one overwrites the entry. A cache error is logged and only costs a new answer.
- LLM query transformations are cached in the same file (table `query_transforms`). Their key holds the rendered transformation prompt and the resolved provider, model and base URL. Because the answer key contains the transformed query, a profile with an automatic transformation could otherwise almost never hit a cached answer. Without sources the answer key leaves out a transformed query that is used only for the search. Translations by the Charles Translator are not cached. Deleting answers in the Cache dialog keeps the transformations; `TRANSFORM_CACHE_VERSION` invalidates them all.
- Every `sources` and `done` event carries `cache_hit` and `cache_key`; the `done` event of a hit also carries `cached_at`.
