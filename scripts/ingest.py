"""Build the index of one local retriever from its [[retrievers]] entry.

    uv run python scripts/ingest.py --retriever <id> [--path <dir>] [--no-reset]

Needs the ``local`` extra (``uv sync --extra local``).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.config import get_settings  # noqa: E402
from app.instance import InstanceConfigError, load_instance_config  # noqa: E402
from app.logging_config import configure_logging  # noqa: E402
from app.retrieval.local.config import EXTRA, REQUIRES, local_retriever_config  # noqa: E402
from app.retrieval.registry import missing_modules  # noqa: E402


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Index the documents of one local retriever (Qdrant + BM25 catalog).")
    parser.add_argument("--retriever", required=True, help="Id of a local retriever in the instance config.")
    parser.add_argument("--path", default=None, help="File or directory to ingest. Default: the retriever's source_dir.")
    parser.add_argument("--no-reset", action="store_true", help="Do not recreate the Qdrant collection.")
    args = parser.parse_args(argv)

    try:
        instance = load_instance_config(get_settings().instance_config_path)
        config = local_retriever_config(instance.retrievers, args.retriever)
    except (InstanceConfigError, ValueError) as exc:
        parser.error(str(exc))
    path = Path(args.path) if args.path else config.source_dir
    if path is None:
        parser.error(f"Retriever '{args.retriever}' has no source_dir; pass --path.")
    missing = missing_modules(REQUIRES)
    if missing:
        parser.error(f"Local retrieval needs the '{EXTRA}' extra ({', '.join(missing)} missing): run `uv sync --extra {EXTRA}`.")

    from app.retrieval.local.ingest import ingest

    configure_logging("ingest")
    result = ingest(config, path, reset=not args.no_reset)
    print(f"Loaded documents: {result['documents_loaded']}")
    print(f"Indexed chunks: {result['chunks_indexed']}")
    print(f"Collection: {result['collection']}")


if __name__ == "__main__":
    main()
