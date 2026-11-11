"""The settings of one local retriever: one corpus, its index and how it was cut.

Light on purpose: the registry and the instance config read it on a server
without the ``local`` extra.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.retrieval.config import RetrieverConfigError, read_config


@dataclass(frozen=True, slots=True)
class LocalConfig:
    """A ``[[retrievers]]`` entry of type ``local``."""

    qdrant_collection: str
    catalog_path: Path
    embedding_model: str
    # One of the two: a Qdrant directory on disk, or a Qdrant server.
    qdrant_path: Path | None = None
    qdrant_url: str = ""
    chunk_size: int = 800
    chunk_overlap: int = 120
    # What scripts/ingest.py indexes when it is not given a path.
    source_dir: Path | None = None
    min_score: float = 0.2
    min_relative_score: float = 0.3


def parse_config(raw: Mapping[str, Any]) -> LocalConfig:
    config = read_config(LocalConfig, raw)
    for name in ("qdrant_collection", "embedding_model"):
        if not getattr(config, name):
            raise RetrieverConfigError(f"needs a non-empty '{name}'.")
    if config.qdrant_path is None and not config.qdrant_url:
        raise RetrieverConfigError("needs 'qdrant_path' or 'qdrant_url'.")
    if config.chunk_size <= 0 or not 0 <= config.chunk_overlap < config.chunk_size:
        raise RetrieverConfigError("needs chunk_size above 0 and chunk_overlap between 0 and chunk_size.")
    return config
