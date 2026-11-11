# Retrieval and reranking

The supported setup uses the private mSearch service from MAMA AI. Local retrieval (Qdrant + BM25) remains as reference code and is installed only on request (`uv sync --extra local`).

## How retrieval is wired

Every retriever implements one interface (`Retriever` in `app/retrieval/base.py`): `retrieve(query, collection, limit, options)` returns `Snippet`s, best first, with the citations numbered. A retriever reads the options it knows and falls back to its configured default for the rest, so the pipeline does not know which options belong to which retriever. A retriever may also list the collections it can search (`list_collections`); mSearch does, and `/settings` groups that list by the WPs' `collection_prefix`.

The retrievers are declared in the instance config (`[[retrievers]]`, see `instance.example.toml`): each has an `id`, a `type` and the type's own settings. `app/retrieval/registry.py` holds the types (`msearch`, `local`); each type reads its table into a typed config (`MSearchConfig`, `LocalConfig`) without importing anything heavy, and the registry builds each configured retriever on first use. Whatever a type needs is imported when it is built, so a server that only uses mSearch never loads Qdrant, BM25 or the embedding model.

A WP collection names its retriever. A request says where and how to retrieve in one object:

```json
"retrieval": {
  "retriever": "msearch",
  "collection": "64d6f521-…",
  "top_k": 10,
  "options": {"min_relative_score": 0.3, "rescore": false},
  "rerank": {"enabled": false}
}
```

`retriever` is the id of a `[[retrievers]]` entry and `collection` that retriever's own collection id (none for a retriever that is one corpus, such as a local index). Everything may be left out: no retriever means the WP's default collection's, no collection the WP's first collection on that retriever, no `top_k` the `[retrieval]` default, and every option the request leaves out the retriever's configured default (`app/retrieval/resolve.py`). A retriever the WP does not offer is refused (400): a WP offers the retrievers of its collections and, with a `collection_prefix`, every retriever that lists collections. Unknown fields are refused (422), in the request and in `retrieval`.

Each type describes its per-request options (`OptionSpec` in `app/retrieval/base.py`: name, label, kind, range or choices, whether the browser shows it, a note or a warning). An option's default is the field of the same name in the retriever's config, so a server sets it in the instance config. `/settings` serves `retrieval.retrievers`, each retriever with its options and this server's defaults, and the browser draws the shown options of the selected collection's retriever (`frontend/retrieval-options.js`); options that are not shown are still accepted from the API. A request's option the type does not declare, or a value out of range, is a 422.

To add a retriever type, implement the interface, give it a config dataclass with `parse_config` and its `OPTIONS` (each a field of the config), and add it to `RETRIEVER_TYPES` with the modules it needs, the extra that brings them and the config fields that do not change an answer (`key_ignored`, for the answer-cache key). Nothing in `app/api/`, the chat turn or the browser needs to change.

## Retrieval Controls

The web UI lets you tune retrieval while testing:

- the collection, and with it the retriever (a WP's local index, when it has one, is a collection too)
- `top-k` from 0 to 50 (`0` disables retrieval entirely)
- the shown options of the collection's retriever: for mSearch the score relative to the best result, the confidence floor and mSearch's own rescoring; for a local index the relative score. The other options (mSearch's mode, the minimum score, the local dense/BM25 weights) and the `[reranker]` stage are only set through the API.
- retrieve-only mode, which shows chunks without calling the LLM
- LLM model preset or custom model id
- context-window size, with known model defaults from the provider declarations in the instance config
- optional custom OpenAI-compatible LLM base URL and API key in the `LLM API` panel
- editable prompts (see [Prompts and placeholders](prompts.md#prompts-and-placeholders))

## Reranking

After first-stage retrieval (any retriever), an optional cross-encoder reranker can reorder the candidates. The cross-encoder scores each `(question, chunk)` pair jointly, which can improve ordering compared with the bi-encoder/BM25 first stage but is slower, so it only runs on a larger candidate pool (`candidates`) which is then truncated back to `top-k`.

It exists only when the instance config has a `[reranker]` table, and it needs `uv sync --extra rerank`. Without the table nothing is reranked: a request that asks for it runs without it, and `/settings` reports it unavailable. With the table it runs unless the request switches it off, at the request's weight or the table's `weight` (default `0`, which reranks nothing). The weight blends the reranker score with the first-stage score: `0` ignores the reranker, `1` trusts it entirely, and intermediate values mix both (each signal is min-max normalized across the candidates first). `BAAI/bge-reranker-v2-m3` (multilingual, covers Czech) is a good `model`, run locally. Reranking happens before the conversation/token-budget step, so the chunks dropped to fit the context window are chosen from the reranked order.

```toml
[reranker]
model = "BAAI/bge-reranker-v2-m3"
weight = 0.0        # optional; how much its score counts when the request does not say
candidates = 40     # optional
max_length = 512    # optional
batch_size = 16     # optional
device = ""         # optional; "" picks cuda, mps or cpu
```

### Downloading the model

The model is **never downloaded on demand** — the reranker loads with `local_files_only=True`, so a request can never trigger a multi-gigabyte download, and an end user cannot fetch it from the UI. A **developer must download it ahead of time**; until it is present, `reranker_model_available()` returns false and the rerank controls stay hidden.

Download it once (needs internet, ~2.3 GB):

```bash
# into the default Hugging Face cache (~/.cache/huggingface/hub)
python3 -c "from huggingface_hub import snapshot_download; snapshot_download('BAAI/bge-reranker-v2-m3')"
# or with the CLI:
huggingface-cli download BAAI/bge-reranker-v2-m3
```

For another server (e.g. air-gapped), download to a directory and point the `[reranker]` `model` at it:

```bash
huggingface-cli download BAAI/bge-reranker-v2-m3 --local-dir /models/bge-reranker-v2-m3
# copy /models/bge-reranker-v2-m3 to the target machine, then in the instance config:
#   [reranker]
#   model = "/models/bge-reranker-v2-m3"
```

`reranker_model_available()` accepts either a populated HF cache entry or a local directory path.

When reranking is active, the response also carries the pre-rerank top-k (`baseline_chunks`) — the chunks that would have been shown without the cross-encoder. The Sources panel exposes a **Porovnat s pořadím bez re-rankingu** button that reveals a second column with that baseline ordering, so you can compare what reranking changed.

To hide the reranker's latency, the streaming endpoint (`/chat/stream`) reveals progressively: it emits a `preliminary_sources` event with the first-stage hits as soon as retrieval finishes, then runs the cross-encoder and emits the final `sources` event, which replaces them with the reranked order.

## Local retrieval reference

The local Qdrant + BM25 implementation and ingestion scripts remain as reference code. This workflow is not currently maintained or verified end to end. A local retriever is one corpus: its own Qdrant collection, chunk catalog, embedding model and chunking settings.

1. Install the extra: `uv sync --extra local`.
2. Declare the retriever in the instance config and give a WP a collection on it:

   ```toml
   [[retrievers]]
   id = "local-index"
   type = "local"
   qdrant_path = "data/qdrant"          # or qdrant_url = "http://localhost:6333"
   qdrant_collection = "documents"
   catalog_path = "data/processed/chunks.jsonl"
   embedding_model = "BAAI/bge-m3"
   chunk_size = 800                     # optional
   chunk_overlap = 120                  # optional
   source_dir = "data/raw"              # optional: what ingest.py reads by default
   # document_url_prefix = "https://files.example.org/share/v1"   # optional, see below
   # min_score = 0.2, min_relative_score = 0.3 (optional)

   [[wps.collections]]                  # in the WP that offers it
   id = "wp1-local"
   label = "Místní index"
   retriever = "local-index"
   ```

3. Put your `.txt`, `.md`, or `.pdf` files under the `source_dir`.
4. Build the index, then run the app (the WP's collection on it appears in Kolekce; API requests name it with `"retrieval": {"retriever": "local-index"}`):

   ```bash
   uv run python scripts/ingest.py --retriever local-index      # --path <dir> overrides source_dir
   uvicorn app.main:app --reload
   ```

The ingest step recreates (or with `--no-reset` updates) the Qdrant collection at `qdrant_path` / `qdrant_url` and writes the BM25/debug chunk catalog to `catalog_path`.

When the same directory tree is published somewhere (a file share), `document_url_prefix` links each document to it: the prefix plus the file's path below the ingested directory, URL-encoded. That link replaces the document's own `url` metadata. It is read at ingest time only, so changing it needs a new ingest; `[[link_rewrites]]` can still rewrite the stored links at answer time.

## Add Local Documents

Put `.txt`, `.md`, or `.pdf` files under the local retriever's `source_dir` (for example `data/raw/`).

Text and Markdown files may include simple metadata frontmatter:

```md
---
title: Bitva na Bílé hoře
url: https://example.org/source
source_name: archive
document_type: article
historical_period: raný novověk
---

Document text...
```

## Czech Wikipedia Test Data

The legacy Czech Wikipedia downloader provides test data for the local Czech-history reference workflow. Its default seed file is not included in a clean checkout; supply your own with `--questions`.

```bash
uv run python scripts/download_wikipedia.py --questions path/to/questions.txt --limit 100
```

By default, the script reads the legacy downloader seed file at `data/collections/czech_history/questions/questions.txt`, searches Czech Wikipedia, and saves Markdown files with metadata into `data/raw/wikipedia/`. You can point it at another seed file with `--questions`; the app's own random/prepared questions now live separately under `data/questions/`.

## Retrieval implementation notes

- The default mSearch mode is hybrid. It can return very short keyword snippets; check whether they provide enough evidence for grounded answers.
- The local reference stack uses local or remote Qdrant, sentence-transformers embeddings, and hybrid dense + BM25 retrieval (default weights 0.7/0.3).
