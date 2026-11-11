from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi import HTTPException  # noqa: E402

from app.logging_config import configure_logging  # noqa: E402
from app.models import ChatRequest, ChatResponse  # noqa: E402


def _parse_selection(raw: str) -> tuple[str, str]:
    if "=" not in raw:
        raise argparse.ArgumentTypeError(f"--selection must be name=value, got: {raw!r}")
    name, value = raw.split("=", 1)
    name = name.strip()
    if not name:
        raise argparse.ArgumentTypeError(f"--selection name must be non-empty, got: {raw!r}")
    return name, value


def main() -> None:
    parser = argparse.ArgumentParser(description="Ask one question, answered as the server's /chat would answer it.")
    parser.add_argument("question", help="Question to answer.")
    parser.add_argument(
        "--selection",
        action="append",
        default=[],
        type=_parse_selection,
        metavar="NAME=VALUE",
        help=(
            "Set a parameter placeholder, e.g. --selection length=short or "
            "--selection custom_instructions='Buď stručný.'. Repeatable."
        ),
    )
    parser.add_argument(
        "--length",
        default=None,
        help="Shortcut for --selection length=VALUE (e.g. short, medium, long).",
    )
    parser.add_argument("--top-k", type=int, default=None)
    parser.add_argument(
        "--no-sources",
        action="store_true",
        help="Answer without retrieval (same as --top-k 0); the prompt stays the default one.",
    )
    parser.add_argument(
        "--no-cache",
        action="store_true",
        help="Generate a new answer even when the answer cache holds one (the new one replaces it).",
    )
    args = parser.parse_args()

    configure_logging("ask")
    # Imported here: loading the app reads the instance config and the providers.
    from app import main as server

    selections: dict[str, str] = dict(args.selection)
    if args.length is not None:
        selections["length"] = args.length

    try:
        payload, _ = server.answer_chat(
            ChatRequest(
                question=args.question,
                selections=selections,
                retrieval={"top_k": args.top_k},
                use_sources=not args.no_sources,
                bypass_cache=args.no_cache,
            )
        )
    except HTTPException as exc:
        raise SystemExit(f"Error: {exc.detail}") from None
    finally:
        server.pipeline.close()
    response = ChatResponse(**payload)
    print(response.answer)
    if not response.sources:
        return
    print("\nZdroje:")
    for source in response.sources:
        page = f", str. {source.page_number}" if source.page_number else ""
        url = f", {source.url}" if source.url else ""
        print(f"- [{source.citation_id}] {source.title or source.source_path}{page}{url}")


if __name__ == "__main__":
    main()
