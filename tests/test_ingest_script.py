"""scripts/ingest.py: which retriever it indexes, without the local extra."""

import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from app.config import get_settings
from scripts import ingest as script


class IngestScriptTests(unittest.TestCase):
    def run_script(self, *argv: str) -> str:
        with patch("sys.stderr") as stderr, self.assertRaises(SystemExit) as raised:
            script.main(list(argv))
        self.assertEqual(raised.exception.code, 2)
        return "".join(call.args[0] for call in stderr.write.call_args_list)

    def test_the_retriever_is_required(self) -> None:
        self.assertIn("--retriever", self.run_script())

    def test_an_unknown_retriever_is_refused(self) -> None:
        message = self.run_script("--retriever", "nope")

        self.assertIn("No retriever 'nope'", message)
        self.assertIn("Local retrievers: local.", message)

    def test_a_retriever_of_another_type_is_refused(self) -> None:
        self.assertIn("Retriever 'msearch' is of type msearch, not a local index", self.run_script("--retriever", "msearch"))

    def test_without_source_dir_a_path_is_needed(self) -> None:
        # The fixture's local retriever has no source_dir.
        self.assertIn("has no source_dir; pass --path", self.run_script("--retriever", "local"))

    def test_without_the_extra_it_says_what_to_install(self) -> None:
        with patch.object(script, "missing_modules", lambda modules: ["qdrant_client"]):
            message = self.run_script("--retriever", "local", "--path", "data/raw")

        self.assertIn("uv sync --extra local", message)

    def test_it_indexes_the_retrievers_source_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            config = root / "instance.toml"
            config.write_text(
                get_settings().instance_config_path.read_text(encoding="utf-8").replace(
                    'embedding_model = "BAAI/bge-m3"\n', f'embedding_model = "BAAI/bge-m3"\nsource_dir = "{root / "raw"}"\n'
                ),
                encoding="utf-8",
            )
            calls = []
            fake_ingest = lambda config, path, reset: calls.append((config.qdrant_collection, path, reset)) or {  # noqa: E731
                "documents_loaded": 1, "chunks_indexed": 2, "collection": config.qdrant_collection,
            }
            with patch.object(get_settings(), "instance_config_path", config), patch.object(
                script, "missing_modules", lambda modules: []
            ), patch.dict(sys.modules, {"app.retrieval.local.ingest": SimpleNamespace(ingest=fake_ingest)}), patch(
                "builtins.print"
            ):
                script.main(["--retriever", "local", "--no-reset"])

        self.assertEqual(calls, [("czech_history_chunks", root / "raw", False)])


if __name__ == "__main__":
    unittest.main()
