"""Local retrieval: dense vectors in Qdrant plus BM25 over the chunk catalog.

Importing this package loads Qdrant and BM25, and using it loads the embedding
model. The registry imports it only when a local retriever is built.
"""

from __future__ import annotations

import logging

from app.config import Settings
from app.retrieval.local.embeddings import EmbeddingProvider, SentenceTransformerEmbeddings
from app.retrieval.local.hybrid import HybridRetriever
from app.retrieval.local.vector_store import QdrantVectorStore

logger = logging.getLogger(__name__)


def load_embeddings(settings: Settings) -> EmbeddingProvider:
    logger.info("Loading embedding model: %s", settings.embedding_model)
    return SentenceTransformerEmbeddings(settings.embedding_model)


def open_vector_store(settings: Settings, embeddings: EmbeddingProvider) -> QdrantVectorStore:
    return QdrantVectorStore(
        collection=settings.qdrant_collection,
        vector_size=embeddings.dimension,
        path=settings.qdrant_path,
        url=settings.qdrant_url or None,
    )


def build_retriever(settings: Settings, embeddings: EmbeddingProvider | None = None) -> HybridRetriever:
    """The local retriever over the index that ``ingest`` wrote.

    ``embeddings`` replaces the configured embedding model, for tests.
    """

    embeddings = embeddings or load_embeddings(settings)
    vector_store = open_vector_store(settings, embeddings)
    vector_store.ensure_collection(reset=False)
    return HybridRetriever(
        embeddings,
        vector_store,
        settings.chunk_catalog_path,
        min_score=settings.min_score,
        min_relative_score=settings.min_relative_score,
    )
