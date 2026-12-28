# Usage analytics and logging

The app writes two separate outputs: structured usage events for statistics, and ordinary log files for operators.

## Usage analytics

Usage analytics are enabled by default and written as append-only monthly JSONL
files under `logs/events/` (gitignored), named `usage-YYYY-MM.jsonl`. They record app opens, completed
or failed turns, actual upstream LLM calls, configuration choices, timings, and
text lengths. They do not record question text, answer text, prompt text, source
text, IP addresses, User-Agent strings, or API keys. Questions are represented
by an unsalted SHA-256 hash plus prepared/default-question classification.
The browser's random id is recorded only as a SHA-256 hash (`client_id`), because
the id itself proves ownership of shared items.

Configure the writer in `.env`:

```env
ANALYTICS_ENABLED=true
ANALYTICS_DIR=logs/events
ANALYTICS_INSTANCE_ID=czd-avatar
```

Retention is indefinite and manual. To inspect all available monthly files:

```bash
uv run python scripts/usage_report.py
uv run python scripts/usage_report.py --from 2026-08-01 --wp WP1-ukazka
uv run python scripts/usage_report.py --json
uv run python scripts/usage_report.py --csv > usage.csv
```

The report skips malformed or unknown-schema lines and prints how many it
skipped. It supports filters for event, WP, operation, provider, model, endpoint,
collection, prompt, key source, status, error code, date range and hashed browser id (`--client-id`); see `--help`. Days are Prague calendar
days, as in the daily request limit, while the files are split by UTC month.

`provider` is the id of the configured provider the request went to. A request to
a user's own API URL has `custom`; older records may name a configured provider
there, but their `endpoint_host` is right.

A turn records the retrieval the request asked for: `retriever`, `collection`
(only with sources), `retrieval_options` and `top_k` as sent, and the
`rerank_*` values; an omitted one is the server default. Older records name the
collection `msearch_collection`; the report's collection filter and count read
that too.

`/chat` (`mode: "blocking"`) and `/chat/stream` (`mode: "streaming"`) record a
turn with the same fields, because they run the same turn; only `http_status`
differs on a failure (a stream has already answered 200). A turn the user
cancels is recorded as cancelled and also logged in the server log.

An answer served from the [answer cache](architecture.md#answer-cache)
is still a `turn` event, with `cache_hit: true` (other chat turns have
`false`). It makes no `upstream_call`. Its `estimated_total_input_tokens` is
the estimate from when the answer was generated. The report counts
hits in its `cache_hit` section, leaves them out of the timings (they are a
fixed-pace replay) and filters them with `--cache-hit yes|no`.

`source` says where a request came from: `ui` (the page), `cache_warming` (filling
the answer cache; `api` in older records) or `api` (anything else).

Every chat turn, also a cached, failed or cancelled one, has `is_follow_up`:
true when the question was sent with earlier conversation turns or a summary of
them. Retrieval-only requests (`operation: "retrieve_only"`) do not have it.

### Tokens and cost

An `upstream_call` event has two kinds of token counts:

- `input_tokens_estimated`, `output_tokens_estimated` and
  `reasoning_tokens_estimated` are always there, estimated as one token per 2.8
  characters. Reasoning is part of the output, but can be estimated only from a
  trace the provider sends; some models reason without sending one.
- `input_tokens`, `cached_input_tokens`, `output_tokens` and `reasoning_tokens`
  are the provider's own counts, from the `usage` object of its response.
  `cached_input_tokens` (served from the provider's prompt cache) is part of the
  input, `reasoning_tokens` part of the output. Some providers count reasoning
  in the output without giving `reasoning_tokens`.

`cost` is the price the provider reports for the call, in `usage` or in LiteLLM's
`x-litellm-response-cost` header. It need not be what you are billed. The event does
not record a currency; OpenRouter reports US dollars. Sum it over `upstream_call`
events, not turns, so that query rewrites and conversation summaries count too.

A value the provider did not send is `null`, while a cost of `0` means it reported
a free call. OpenRouter sends `usage` with every answer; many others send it in a
stream only when asked, which the provider option
[`stream_usage`](configuration.md) turns on. A stream sends it last, so a
cancelled one usually has none.

## Admin statistics

The page `/admin` (the `Administrace` button in the app, for logged-in admins) shows the numbers of
this endpoint on its `Statistiky` tab.

`GET /admin/stats` returns overall usage numbers for a logged-in admin. It exists only
with [user accounts](accounts.md) on; the shared admin password does not open it. It returns
nothing per user and no browser or session id. Parameters:

- `days`: `7`, `30` (default) or `90` Prague calendar days, today included.
- `source`: `app` (default) counts only requests from the page (`source: "ui"`), `all` also
  those sent to the API directly, cache warming included.
- `provider`: only this provider's id.

`current` and `previous` (the same number of days before) hold:

- `questions`: chat turns. `cached`, `follow_ups` and `failed` are parts of it; a cancelled
  answer is not a failed one.
- `question_kinds`: the questions that are not follow-ups, split into `first` (the first prepared
  question of the WP), `prepared` (another prepared one) and `own` (anything else, also an edited
  prepared question).
- `cache_warming`: chat turns made to fill the answer cache, whatever `source` is; with
  `source=all` they are also part of `questions`. Answers a run from the Cache dialog finds
  already cached make no turn.
- `retrieval_only`: requests for sources only, not part of `questions`. They use no provider,
  so it is `null` with a `provider` filter.
- `tokens_without_cache`: input and output of all upstream calls, the provider's counts where
  it sent them and otherwise the estimates. `tokens` adds the estimates for answers served from
  the answer cache.
- `cost`: the sum of the reported costs, `null` when no call reported one. `cost_since` is the
  first day with recorded costs when the period also has older calls from before costs were
  recorded, otherwise `null`. A `previous` period with such calls has the cost `null`.
- `cost_own_keys`: the part of `cost` for calls made with a user's own API key
  (`key_source: "browser"`), `null` when there is none.
- `active_users`: users with at least one counted request, from the accounts database. It leaves
  out users who only got cached answers, and deleted users, and ignores `source` and `provider`.

The rest covers the current period: `by_day` (questions per day and WP), `wps`, `providers`,
`models` (the seven with the most questions; the others summed in `other_models`), `prompts` (the
users' own prompts are one row with the id `null`) and `used_providers` (the choices for the
provider filter). A question that failed before a model was chosen has the provider and model `null`.

A model's `display_name` is the one from the instance config, empty when none is set.

The event files are read at most once a minute (`RecentEvents` in `app/usage_stats.py`), so the
numbers can be that old.

## Logs

Each start of the server or of a script creates a new timestamped log file in `logs/`, for example:

```text
logs/api-20260424-104255.log
logs/ingest-20260424-104501.log
logs/ask-20260424-104712.log
logs/download-wikipedia-20260424-104900.log
```

The console and the file get the same lines (`download_wikipedia.py` writes only to its file). They record what happened (the provider and model, retrieval counts and collection, timings, answer lengths, cancellations) and the full detail of errors, including upstream responses, but not question or answer text. Log files are not rotated or deleted automatically.
