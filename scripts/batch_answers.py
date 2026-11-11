from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi import HTTPException  # noqa: E402

from app.logging_config import configure_logging  # noqa: E402
from app.models import ChatRequest, ChatResponse  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Answer all questions from a text file and save them to disk.")
    parser.add_argument(
        "--questions",
        default="data/collections/czech_history/questions/questions.txt",
        help="Path to the input questions file.",
    )
    parser.add_argument("--output", default="answers_avatar.txt", help="Path to the output answers file.")
    parser.add_argument("--length", default="medium", help="Answer length to use (short, medium, long).")
    parser.add_argument(
        "--no-cache",
        action="store_true",
        help="Generate new answers even when the answer cache holds them (the new ones replace them).",
    )
    args = parser.parse_args()

    configure_logging("batch-answers")
    # Imported here: loading the app reads the instance config and the providers.
    from app import main as server

    questions_path = Path(args.questions)
    output_path = Path(args.output)
    questions = [line.strip() for line in questions_path.read_text(encoding="utf-8").splitlines() if line.strip()]

    sections: list[str] = []
    try:
        for index, question in enumerate(questions, start=1):
            try:
                payload, _ = server.answer_chat(
                    ChatRequest(question=question, selections={"length": args.length}, bypass_cache=args.no_cache)
                )
            except HTTPException as exc:
                raise SystemExit(f"Error on question {index}: {exc.detail}") from None
            response = ChatResponse(**payload)
            source_lines = [
                f"- [{source.citation_id}] {source.title or source.source_path}"
                + (f", str. {source.page_number}" if source.page_number else "")
                + (f", {source.url}" if source.url else "")
                for source in response.sources
            ]
            sections.append(
                "\n".join(
                    [
                        f"Q{index}: {question}",
                        f"A{index}: {response.answer}",
                        "Zdroje:",
                        *source_lines,
                        "",
                    ]
                ).strip()
            )
    finally:
        server.pipeline.close()

    output_path.write_text("\n\n".join(sections) + "\n", encoding="utf-8")
    print(f"Wrote {len(questions)} answers to {output_path}")


if __name__ == "__main__":
    main()
