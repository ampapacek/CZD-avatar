from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from app.retrieval.local.build import load_embeddings, open_vector_store
from app.retrieval.local.catalog import save_chunk_catalog
from app.retrieval.local.chunking import chunk_documents
from app.retrieval.local.config import LocalConfig
from app.retrieval.local.documents import load_documents
from app.retrieval.local.embeddings import EmbeddingProvider

logger = logging.getLogger(__name__)


def ingest(
    config: LocalConfig,
    path: Path,
    reset: bool = True,
    embeddings: EmbeddingProvider | None = None,
) -> dict[str, Any]:
    """Chunk the documents under ``path`` into the local index: the Qdrant
    collection and the chunk catalog that BM25 reads.

    ``embeddings`` replaces the configured embedding model, for tests.
    """

    logger.info("Starting ingestion from %s", path)
    documents = load_documents(path, config.document_url_prefix)
    chunks = chunk_documents(documents, config.chunk_size, config.chunk_overlap)
    embeddings = embeddings or load_embeddings(config)
    vector_store = open_vector_store(config, embeddings)
    try:
        vector_store.ensure_collection(reset=reset)
        if chunks:
            vector_store.upsert_chunks(chunks, embeddings.embed_texts([chunk.text for chunk in chunks]))
    finally:
        vector_store.close()
    save_chunk_catalog(config.catalog_path, chunks)
    logger.info("Ingestion complete: %s documents, %s chunks", len(documents), len(chunks))
    return {
        "documents_loaded": len(documents),
        "chunks_indexed": len(chunks),
        "collection": config.qdrant_collection,
    }
