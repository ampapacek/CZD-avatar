# CZD-avatar

CZD-avatar is a web app for asking questions over document collections in the
[CZDEMOS4AI project](https://prg.ai/projekty/czdemos4ai/). It retrieves source
passages, streams an answer with citations, and shows the cited documents so
the answer can be checked.

**The supported setup needs access to the private mSearch service from MAMA AI
and to an OpenAI-compatible LLM provider.** Cloning this repository alone is not
enough. The main audience is ÚFAL colleagues and the people who run the app.

Besides question answering, the app offers editable prompt profiles with
configurable placeholders, model selection, a conversation mode, history,
answer sharing and optional user accounts.

The project is organised in work packages (WPs: history, media, law, addiction
studies). What a server offers (its WPs, built-in prompts, document collections,
prepared questions, LLM providers and retrievers) is set in that server's
*instance config*, a TOML file that is not part of the repository; the code
knows no specific WP. Retrieval goes through a small retriever interface with
two types: the hosted mSearch service (the supported one) and a local
Qdrant + BM25 index (reference code).

## Requirements

- Python 3.12 and [uv](https://docs.astral.sh/uv/)
- mSearch credentials and access to the relevant collections
- An API key for an OpenAI-compatible LLM provider

Node.js is needed only to change the frontend; the repository includes the
built frontend bundle.

## Quick start

Install the app into `.venv` and create the config files:

```bash
uv sync                      # mSearch only; add --extra local / --extra rerank for those
cp .env.example .env
mkdir -p data/instances
cp instance.example.toml data/instances/local.toml
```

Then:

1. In `data/instances/local.toml`, set your LLM provider (`[[providers]]`), your
   mSearch URL (`[[retrievers]]`) and at least one WP with a collection and a
   prompt. Every key is explained in the file itself.
2. In `.env`, set the provider's API key and the mSearch credentials, and check
   that `INSTANCE_CONFIG_PATH=data/instances/local.toml`. The app does not start
   without a valid instance config and says what is missing.

The default install has no torch, Qdrant or sentence-transformers. A local
retriever needs the `local` extra and the cross-encoder reranker the `rerank`
extra (`uv sync --extra local --extra rerank`); the app refuses to start when
the instance config uses one that is not installed.

Start the app:

```bash
uv run uvicorn app.main:app --reload
```

Open http://127.0.0.1:8000. Pick a work package, collection, model and prompt
profile, and ask a question. The question-mark button in the top bar opens the
Help dialog (`Nápověda`, in Czech), which explains the interface.

## Documentation

For people running a server:

- [Configuration and LLM providers](docs/configuration.md): `.env`, providers, models, retrievers
- [Prompts, placeholders and work packages](docs/prompts.md): the instance config, prompt profiles, answering without sources
- [Retrieval and reranking](docs/retrieval.md): retrieval options, the reranker, the local index
- [User accounts and the daily limit](docs/accounts.md)
- [Usage analytics and logging](docs/analytics.md)
- [Deployment](docs/deployment.md): pull-based deployment with a systemd timer

For developers:

- [Architecture and development](docs/architecture.md): code layout, API, command-line scripts, tests, the answer cache
