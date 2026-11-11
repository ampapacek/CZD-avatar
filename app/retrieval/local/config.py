"""The settings of one local retriever: one corpus, its index and how it was cut.

Light on purpose: the registry and the instance config read it on a server
without the ``local`` extra.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.retrieval.base import MIN_RELATIVE_SCORE_OPTION, MIN_SCORE_OPTION, OptionSpec
from app.retrieval.config import RetrieverConfigError, read_config

# What building a local retriever imports: comes with the ``local`` extra.
REQUIRES = ("qdrant_client", "sentence_transformers", "rank_bm25", "pypdf", "numpy")
EXTRA = "local"

# The per-request options, in the order the browser draws them.
OPTIONS = (
    MIN_RELATIVE_SCORE_OPTION,
    OptionSpec("dense_weight", "Váha embeddingů", "number", 0.0, 1.0, 0.05, shown=False),
    OptionSpec("bm25_weight", "Váha BM25", "number", 0.0, 1.0, 0.05, shown=False),
    MIN_SCORE_OPTION,
)
# Config fields that do not change an answer, left out of the answer-cache key.
KEY_IGNORED = frozenset({"source_dir", "document_url_prefix"})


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
    # Ingest only: each document links to this prefix plus its path below the
    # ingested directory (a published copy of the same tree). Empty: no link
    # unless the document's own metadata has one.
    document_url_prefix: str = ""
    min_score: float = 0.2
    min_relative_score: float = 0.3
    # How much the dense and the BM25 score count in the hybrid score.
    dense_weight: float = 0.7
    bm25_weight: float = 0.3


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


def local_retriever_config(retrievers: Sequence[Any], retriever_id: str) -> LocalConfig:
    """The config of the local retriever ``retriever_id`` among the instance
    config's ``[[retrievers]]``; ValueError when there is none."""

    entry = next((item for item in retrievers if item.id == retriever_id), None)
    local_ids = [item.id for item in retrievers if isinstance(item.config, LocalConfig)]
    known = f" Local retrievers: {', '.join(local_ids)}." if local_ids else " The instance config has no local retriever."
    if entry is None:
        raise ValueError(f"No retriever '{retriever_id}' in the instance config.{known}")
    if not isinstance(entry.config, LocalConfig):
        raise ValueError(f"Retriever '{retriever_id}' is of type {entry.type}, not a local index.{known}")
    return entry.config
