"""Reading a retriever's table of the instance config, without its extra."""

import unittest
from pathlib import Path

from app.retrieval.config import RetrieverConfigError
from app.retrieval.local.config import parse_config as parse_local


class LocalConfigTests(unittest.TestCase):
    REQUIRED = {"qdrant_collection": "chunks", "catalog_path": "data/c.jsonl", "embedding_model": "m", "qdrant_path": "data/q"}

    def test_paths_and_defaults(self) -> None:
        config = parse_local(self.REQUIRED)

        self.assertEqual((config.catalog_path, config.qdrant_path), (Path("data/c.jsonl"), Path("data/q")))
        self.assertEqual((config.chunk_size, config.chunk_overlap, config.source_dir), (800, 120, None))
        self.assertEqual((config.min_score, config.min_relative_score), (0.2, 0.3))

    def test_a_qdrant_server_instead_of_a_path(self) -> None:
        raw = {key: value for key, value in self.REQUIRED.items() if key != "qdrant_path"}

        self.assertEqual(parse_local({**raw, "qdrant_url": "http://q.test"}).qdrant_url, "http://q.test")
        with self.assertRaises(RetrieverConfigError):
            parse_local(raw)

    def test_invalid_tables_are_refused(self) -> None:
        for raw in (
            {key: value for key, value in self.REQUIRED.items() if key != "embedding_model"},
            {**self.REQUIRED, "chunk_size": "800"},
            {**self.REQUIRED, "chunk_size": 100, "chunk_overlap": 100},
            {**self.REQUIRED, "catalog_path": ""},
            {**self.REQUIRED, "top_k": 5},
        ):
            with self.subTest(raw=raw), self.assertRaises(RetrieverConfigError):
                parse_local(raw)


if __name__ == "__main__":
    unittest.main()
