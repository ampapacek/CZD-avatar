"""Document links of a local retriever's ingested files."""

import tempfile
import unittest
from pathlib import Path

import pytest

pytest.importorskip("pypdf")

from app.retrieval.local.documents import load_documents  # noqa: E402


class DocumentUrlTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "corpus"
        (self.root / "Dějiny 1").mkdir(parents=True)
        (self.root / "Dějiny 1" / "Karel IV.md").write_text("# Karel IV.\n\nText.", encoding="utf-8")
        (self.root / "own.md").write_text("---\nurl: https://own.test/doc\n---\n# Own\n\nText.", encoding="utf-8")

    def _urls(self, path: Path, prefix: str = "") -> dict[str, tuple[str | None, str | None]]:
        return {
            Path(doc.metadata["source_path"]).name: (doc.metadata["document_url"], doc.metadata["url"])
            for doc in load_documents(path, prefix)
        }

    def test_without_a_prefix_only_the_documents_own_url_is_linked(self) -> None:
        self.assertEqual(
            self._urls(self.root),
            {"Karel IV.md": (None, None), "own.md": (None, "https://own.test/doc")},
        )

    def test_the_prefix_links_each_file_by_its_path_below_the_ingested_directory(self) -> None:
        urls = self._urls(self.root, "https://files.test/share/v1/")
        self.assertEqual(urls["Karel IV.md"][0], "https://files.test/share/v1/D%C4%9Bjiny%201/Karel%20IV.md")
        # The published copy wins over the document's own source link.
        self.assertEqual(urls["own.md"], ("https://files.test/share/v1/own.md", "https://files.test/share/v1/own.md"))

    def test_a_single_file_is_linked_by_its_name(self) -> None:
        urls = self._urls(self.root / "own.md", "https://files.test/share")
        self.assertEqual(urls["own.md"][0], "https://files.test/share/own.md")


if __name__ == "__main__":
    unittest.main()
