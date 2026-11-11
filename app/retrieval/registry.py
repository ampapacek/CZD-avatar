from __future__ import annotations

import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from app.config import Settings
from app.retrieval import msearch
from app.retrieval.base import Retriever
from app.retrieval.local import config as local_config


@dataclass(frozen=True, slots=True)
class RetrieverType:
    """One kind of retriever: how to read its config table and how to build it.

    ``parse_config`` turns the type's ``[[retrievers]]`` settings into its config
    object without importing anything heavy; ``build`` gets that object and
    imports what the type needs, so a server that never uses the type never
    loads it. ``requires`` are the modules ``build`` imports, which come with
    the ``extra`` of the project (``uv sync --extra <extra>``).
    """

    build: Callable[[Any], Retriever]
    parse_config: Callable[[Mapping[str, Any]], Any] = lambda raw: raw
    # Shown in messages ("Local retrieval is not enabled ...").
    label: str = ""
    discovers_collections: bool = False
    # Whether a collection on this retriever names a collection of the
    # retriever (``remote_id``); a local retriever is one corpus and does not.
    needs_remote_id: bool = False
    requires: tuple[str, ...] = ()
    extra: str = ""


def _build_local(config: local_config.LocalConfig) -> Retriever:
    from app.retrieval.local.build import build_retriever

    return build_retriever(config)


RETRIEVER_TYPES: Mapping[str, RetrieverType] = {
    "msearch": RetrieverType(
        msearch.MSearchRetriever,
        parse_config=msearch.parse_config,
        label="mSearch",
        discovers_collections=True,
        needs_remote_id=True,
    ),
    "local": RetrieverType(
        _build_local,
        parse_config=local_config.parse_config,
        label="Local",
        requires=("qdrant_client", "sentence_transformers", "rank_bm25", "pypdf", "numpy"),
        extra="local",
    ),
}


def _configs_from_settings(settings: Settings) -> dict[str, Any]:
    """Until the instance config declares the retrievers: one per type, from ``.env``."""

    return {
        "msearch": msearch.MSearchConfig(
            base_url=settings.msearch_base_url,
            username_env="MSEARCH_USERNAME",
            password_env="MSEARCH_PASSWORD",
            mode=settings.msearch_mode,
            min_confidence=settings.msearch_min_confidence,
            rescore=settings.msearch_rescore,
            min_score=settings.min_score,
            min_relative_score=settings.min_relative_score,
            timeout=settings.msearch_timeout,
            collections_cache_ttl_seconds=settings.msearch_collections_cache_ttl_seconds,
        ),
        "local": local_config.LocalConfig(
            qdrant_collection=settings.qdrant_collection,
            catalog_path=settings.chunk_catalog_path,
            embedding_model=settings.embedding_model,
            qdrant_path=settings.qdrant_path,
            qdrant_url=settings.qdrant_url,
            chunk_size=settings.chunk_size,
            chunk_overlap=settings.chunk_overlap,
            source_dir=settings.raw_data_dir,
            min_score=settings.min_score,
            min_relative_score=settings.min_relative_score,
        ),
    }


class Retrievers:
    """The configured retrievers by id, each built on first use.

    Until retrievers are declared in the instance config there is one per type,
    and its id is the type's name.
    """

    def __init__(self, settings: Settings, types: Mapping[str, RetrieverType] = RETRIEVER_TYPES) -> None:
        self._configs = _configs_from_settings(settings)
        self._types = types
        self._built: dict[str, Retriever] = {}
        self._lock = threading.Lock()

    def ids(self) -> list[str]:
        return list(self._types)

    def get(self, retriever_id: str) -> Retriever:
        with self._lock:
            if retriever_id not in self._built:
                if retriever_id not in self._types:
                    raise RuntimeError(f"Unknown retrieval backend: {retriever_id}")
                self._built[retriever_id] = self._types[retriever_id].build(self._configs.get(retriever_id))
            return self._built[retriever_id]

    def list_collections(self, force_refresh: bool = False) -> list[dict[str, str]]:
        """The collections of every retriever that can list them."""

        return [
            collection
            for retriever_id, retriever_type in self._types.items()
            if retriever_type.discovers_collections
            for collection in self.get(retriever_id).list_collections(force_refresh)
        ]

    def close(self) -> None:
        with self._lock:
            built, self._built = self._built, {}
        for retriever in built.values():
            close = getattr(retriever, "close", None)
            if callable(close):
                close()
