# Prompts, placeholders and work packages

A **work package (WP)** groups built-in prompts, document collections and prepared questions. In the app the user picks a WP first; it decides which prompts and collections are offered, and selecting it loads its default prompt and collection. The WPs a server offers are defined in its instance config; the code knows no specific WP.

## Instance config

Each server has one TOML file, named by `INSTANCE_CONFIG_PATH` in `.env`, that lists its WPs, LLM providers and their models, and its retrievers. [`instance.example.toml`](../instance.example.toml) in the repository root documents every key. Real files live in `data/instances/` (gitignored) and are copied to each server by hand. Without a valid file the app refuses to start and says what to fix. Restart the app after editing it.

- The file is TOML because prompts are long multi-line Czech texts: literal strings (`'''...'''`) keep them exactly as written, and the file can carry comments. The app only reads it; what it writes at runtime (shared prompts, placeholders, history) goes to JSON files under `data/`.
- What the file defines is what the server offers. The first WP is the default. With a single WP the UI hides every WP selector.
- Providers: `[[providers]]` and `default_provider`, see [Configuration](configuration.md#llm-providers). Retrieval: `[[retrievers]]`, the optional `[retrieval]` (`top_k`) and `[reranker]`, see [Configuration](configuration.md#retrievers-and-the-reranker) and [Retrieval](retrieval.md).
- `app_title` is the page title; `shared_presets = false` switches shared prompts off (see [Prompt profiles](#prompt-profiles)); `[[link_rewrites]]` rewrites source links before they are shown.
- **Collections.** `[[wps.collections]]` entries are `{id, label, retriever, remote_id}`: the retriever the collection is on and, for a retriever that holds several collections (mSearch), the collection's id there. A retriever that can list its collections (mSearch) also adds, for a WP with a `collection_prefix`, every collection whose name starts with that prefix followed by `-`, newest first. This live list is refreshed daily (and by `Obnovit modely a kolekce`) and replaces the configured collections of that retriever, which remain the fallback when the list is unavailable and the default selection when present. A WP's collection on another retriever (a local index) stays.
- **Provider restriction.** `allowed_providers` on a WP lists the only provider ids that may receive its collection content; the UI then offers only those providers in that WP. The server checks it by WP and by collection, so a request naming another WP cannot get a restricted collection to another provider, and a custom base URL never passes. Without retrieval the restriction does not apply, since no collection content is sent.
- **Prepared questions.** A WP's `questions` list feeds the `Náhodná otázka` button (`GET /questions/random?wp_id=...`) and the `Připravené otázky` list (`GET /questions?wp_id=...`). Without it those buttons are hidden for that WP.
- The loader rejects unknown keys, duplicate ids, references to things the file does not define (a retriever, a default prompt or collection, a provider), a collection without the `remote_id` its retriever needs, invalid provider or model declarations, and a retriever or reranker whose extra is not installed.
- Tests use the synthetic `tests/fixtures/instance.toml`, never a real file.

## Prompt profiles

A *profile* (prompt preset) is a system prompt, a user prompt template, optional placeholder definitions and an optional query transformation. The profile list in the UI merges three kinds:

- **Built-in** profiles come from the instance config (`[[wps.prompts]]`) and are read-only; editing one saves a copy. An admin can attach a query transformation to a built-in profile from Settings without copying it; it is stored in the shared prompts file under `builtin_overrides`.
- **Local** profiles live in the browser's `localStorage` (key `czdemos4ai-local-prompt-presets`). They are private to that browser.
- **Shared** profiles live on the server in `data/prompt_presets.json` (`PROMPT_PRESETS_PATH`; may be absent) and are offered to everyone. Anyone can share a profile. Changing or deleting one needs the browser (or account) that created it, or admin access. Saving one under a built-in profile's id, which would replace that built-in for everybody, needs admin access (400 otherwise); a non-admin's edit is saved as a new profile. A profile id is `[a-z0-9-]{1,64}`; the server makes one from the name and avoids built-in ids. With `shared_presets = false` in the instance config, no shared profiles are listed or saved and the UI hides `Sdílet s ostatními`.

A saved profile record is `{id, name, wp_id, note, system_prompt, user_prompt_template, placeholders, query_transform, owner_id, updated_at}`. `note` is shown to users and never sent to the model. The owner id is never returned to the browser; lists mark the requester's own records with `mine: true`. A profile whose `wp_id` the server does not define is kept but not listed, so one file can serve servers with different WPs.

The default prompt texts are in `app/chat/prompts.py`; an empty prompt text in a profile or request means that default.

## Placeholders

Every variable in a prompt is a declared **placeholder**, written as `{name}`; write `{{` and `}}` for literal braces. There are two groups:

- **System placeholders** are filled by the server: `{question}`, `{retrieved_snippets}`, `{current_date}` (the server's local date).
- **Parameter placeholders** appear as controls on the main page, one for each such placeholder the selected prompt uses. Each has a `kind`:
  - `select`: named options `{name, label, text}`; the chosen option's `text` is substituted (e.g. `{length}`: short, medium, long).
  - `text`: free text; the typed text is substituted, or the `default` when empty (e.g. `{custom_instructions}`: `Žádné.`).

A placeholder's definition is taken whole from the most specific place that defines it; options are never merged. From the most specific:

1. inline on the selected profile (its `placeholders` map)
2. the browser's own definitions (`localStorage` key `czdemos4ai-local-placeholder-defs`)
3. the shared definitions (`data/placeholders.json`, `PLACEHOLDERS_PATH`; may be absent; changing someone else's needs admin access)
4. the defaults in code (`DEFAULT_PLACEHOLDERS` in `app/stores/placeholders.py`: `length` and `custom_instructions`)
5. otherwise the placeholder is undeclared: it stays in the text as written and the UI warns.

The chat request carries `selections` (`{name: value}`) and `placeholder_defs` (the browser's resolved definitions for the placeholders the prompt uses), so the server substitutes exactly what the browser configured, including definitions that exist only in that browser.

Placeholder definitions edited inline on a shared profile are kept only once the profile is saved; the UI warns until then.

## Query transformation

A profile can rewrite the question before retrieval, for example translate it so that an English collection is searched in English. The settings are in the profile editor (`Transformace dotazu`); on the main page the result can be checked, edited or switched off for the current question (`Pokročilé nastavení` › `Transformace dotazu`).

- A profile's `query_transform` has `enabled`, `auto_apply` (run the default action when the question is sent), a list of `actions` and the `default_action`.
- An action is either `lindat` (machine translation through the LINDAT translation service, `LINDAT_TRANSLATION_BASE_URL`, with a model such as `cs-en`) or `llm` (a prompt template for the selected LLM, which must contain `{question}` and may contain `{instruction}`, a text the user types on the main page).
- By default the transformed query is used only for the search and the original question goes to the model. With `use_transformed_for_answer` the model gets the transformed question too.
- Without sources (`Bez zdrojů` or 0 documents), a transformation that only changes the search query is not run; one used for the answer still runs.
- Each transformation is one request to `/query-transform` and counts against a user's daily limit. LLM transformations are cached (see [Answer cache](architecture.md#how-the-key-is-built)).

## Answering without sources

The `Kolekce` selector ends with **Bez zdrojů**, which turns retrieval off. It behaves exactly like 0 documents (`top_k=0`): nothing is retrieved, a follow-up in a conversation is not rewritten into a search query, there is no Sources panel, and `Pouze vyhledat zdroje` and `Kopírovat se zdroji` are hidden. Search-only query transformations are skipped (see above).

- **The profile stays the same.** Whenever nothing is retrieved (`Bez zdrojů`, 0 documents, or a search that finds nothing), `{retrieved_snippets}` becomes the sentence "Nebyly nalezeny žádné zdroje. Odpověz podle svých znalostí." (`NO_SOURCES_CONTEXT` in `app/chat/prompts.py`).
- **A profile without `{retrieved_snippets}`** (in either text; an empty text counts as the default, which has it) has no use for sources. While it is selected, the UI switches `Kolekce` to `Bez zdrojů` and locks it, with a note under `Profil`; the next profile with sources restores the previous collection. There is no separate flag; the mode follows from the text. A general assistant such as `Obecný asistent` in `instance.example.toml` is an ordinary profile written this way.
- The request carries `use_sources: false`. The mode is saved as the collection value `__no_sources__` in conversation settings and history entries, so restoring them restores the mode. Each turn of a conversation follows the current setting, so one conversation can mix turns with and without sources.
- From the command line: `uv run python scripts/ask.py "…" --no-sources` (same as `--top-k 0`).

## Answer grounding and citations

The default prompt asks the model to:

- answer in the language of the question,
- use only passages that actually support the answer, and cite them,
- say so when the retrieved passages are not enough, and answer carefully from general knowledge,
- not write its own closing source list or footnote definitions.

Read the built-in prompts in the instance config before changing behaviour; they may differ from the default.

The model cites passages as Markdown footnotes with the passage's id, `[^Z1]`, `[^Z2]`. The app shows each citation as that id (`Z3`), the same in the answer text, in the `Poznámky a zdroje` list and on the source card. A copied answer numbers the cited sources 1, 2, 3 in order of first appearance. Clicking a citation jumps to its source card; the cards show the source's title, citation, page and link, and expand to the retrieved passage.

## Data kept in the browser

The browser keeps its state in `localStorage`. The main keys: `czdemos4ai-local-prompt-presets`, `czdemos4ai-local-placeholder-defs`, `czdemos4ai-history-v2`, `czdemos4ai-conversations`, `czdemos4ai-llm-settings` (the selected provider, the model chosen per provider, own API keys, an entered admin password), `czdemos4ai-token-budget`, `czdemos4ai-browser-owner-id` (the browser's random id for shared items), `czdemos4ai-author-name` and `theme`. With user accounts, history and conversations can be kept on the server instead (see [User accounts](accounts.md#history)).
