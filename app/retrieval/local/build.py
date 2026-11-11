"""Building the local retriever over the index that ``ingest`` wrote."""

from __future__ import annotations

import logging

from app.retrieval.local.config import LocalConfig
from app.retrieval.local.embeddings import EmbeddingProvider, SentenceTransformerEmbeddings
from app.retrieval.local.hybrid import HybridRetriever
from app.retrieval.local.vector_store import QdrantVectorStore

logger = logging.getLogger(__name__)


def load_embeddings(config: LocalConfig) -> EmbeddingProvider:
    logger.info("Loading embedding model: %s", config.embedding_model)
    return SentenceTransformerEmbeddings(config.embedding_model)


def open_vector_store(config: LocalConfig, embeddings: EmbeddingProvider) -> QdrantVectorStore:
    return QdrantVectorStore(
        collection=config.qdrant_collection,
        vector_size=embeddings.dimension,
        path=config.qdrant_path,
        url=config.qdrant_url or None,
    )


def build_retriever(config: LocalConfig, embeddings: EmbeddingProvider | None = None) -> HybridRetriever:
    """The local retriever over the index that ``ingest`` wrote.

    ``embeddings`` replaces the configured embedding model, for tests.
    """

    embeddings = embeddings or load_embeddings(config)
    vector_store = open_vector_store(config, embeddings)
    vector_store.ensure_collection(reset=False)
    return HybridRetriever(
        embeddings,
        vector_store,
        config.catalog_path,
        min_score=config.min_score,
        min_relative_score=config.min_relative_score,
        dense_weight=config.dense_weight,
        bm25_weight=config.bm25_weight,
    )
