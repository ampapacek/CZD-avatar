from __future__ import annotations

import copy
import logging
import time
from dataclasses import dataclass, field

from app.config import Settings
from app.instance import default_collection, instance_config
from app.retrieval.links import rewrite_chunk_links
from app.rag.llm import OpenAICompatibleLLM
from app.rag.llm_providers import (
    available_llm_providers,
    provider_api_key,
    provider_concurrency_limits,
    provider_preset,
    resolve_llm_provider,
)
from app.retrieval.reranker import CrossEncoderReranker, RerankEtaEstimator
from app.retrieval.base import RetrievalParams, Snippet
from app.retrieval.registry import Retrievers

logger = logging.getLogger(__name__)


@dataclass
class RetrievalCandidates:
    """First-stage retrieval result, before the cross-encoder reorders it.

    Splitting retrieval from reranking lets the streaming endpoint show the
    first-stage ``baseline`` immediately and swap in the reranked order once the
    (slower) cross-encoder finishes.
    """

    candidates: list[Snippet] = field(default_factory=list)
    # Pre-rerank top_k snapshot (deep-copied so later blending can't mutate it).
    # Empty when reranking is inactive.
    baseline: list[Snippet] = field(default_factory=list)
    rerank_active: bool = False
    rerank_weight: float = 0.0
    resolved_top_k: int = 0


class RAGPipeline:
    def __init__(
        self,
        settings: Settings,
        retrievers: Retrievers | None = None,
        reranker: CrossEncoderReranker | None = None,
    ) -> None:
        self.settings = settings
        self.retrievers = retrievers or Retrievers(instance_config().retrievers)
        # None: this server has no [reranker], and nothing is reranked.
        self.reranker = reranker
        self._rerank_eta = RerankEtaEstimator()
        self._llm: OpenAICompatibleLLM | None = None

    @property
    def llm(self) -> OpenAICompatibleLLM:
        if self._llm is None:
            provider_presets = available_llm_providers()
            provider_id = resolve_llm_provider(self.settings.llm_provider, provider_presets)
            provider_config = provider_preset(provider_id, provider_presets)
            self._llm = OpenAICompatibleLLM(
                api_key=provider_api_key(provider_id, provider_presets),
                model=str(provider_config.get("default_model") or ""),
                base_url=str(provider_config.get("base_url") or ""),
                timeout=self.settings.llm_timeout_seconds,
                concurrency_limits=provider_concurrency_limits(),
            )
        return self._llm

    @llm.setter
    def llm(self, client: OpenAICompatibleLLM) -> None:
        self._llm = client

    def retrieve_with_baseline(
        self,
        question: str,
        params: RetrievalParams,
        timings: dict[str, float | None] | None = None,
    ) -> tuple[list[Snippet], list[Snippet]]:
        """Retrieve chunks and, when reranking is active, the pre-rerank ordering.

        The second list is the top_k the user would have seen without the local
        cross-encoder (a snapshot taken before blending), so the UI can show the
        two orderings side by side. It is empty when local reranking is inactive.
        Note that when mSearch rescoring is on, the candidate pool is already
        cross-encoder-reordered by mSearch, so the baseline reflects that order and
        the local rerank only shows what it adds on top.
        """
        retrieval_started = time.perf_counter()
        candidates = self.retrieve_candidates(question, params)
        retrieval_seconds = time.perf_counter() - retrieval_started
        rerank_started = time.perf_counter()
        reranked = self.apply_rerank(question, candidates)
        rerank_seconds = time.perf_counter() - rerank_started if candidates.rerank_active else None
        if timings is not None:
            timings.update(retrieval_seconds=retrieval_seconds, rerank_seconds=rerank_seconds)
        return reranked, candidates.baseline

    def retrieve_candidates(self, question: str, params: RetrievalParams) -> RetrievalCandidates:
        """Run only the first stage and snapshot the pre-rerank top_k.

        Reranking is deferred to :meth:`apply_rerank` so callers (e.g. the
        streaming endpoint) can surface the baseline before the cross-encoder runs.
        """
        top_k = self.settings.top_k if params.top_k is None else params.top_k
        if top_k <= 0:
            logger.info("Retrieved 0 chunks for top_k=%s; retrieval disabled", top_k)
            return RetrievalCandidates()

        reranker = self.reranker.config if self.reranker is not None else None
        default_weight = reranker.weight if reranker is not None else 0.0
        rerank_weight = default_weight if params.rerank_weight is None else params.rerank_weight
        # With a [reranker] it runs unless the request switches it off; at
        # weight 0 it would change nothing.
        rerank_wanted = (reranker is not None if params.rerank_enabled is None else params.rerank_enabled) and (
            rerank_weight > 0
        )
        if rerank_wanted and reranker is None:
            logger.info("Reranking asked for, but this server has no [reranker]; retrieving without it")
        rerank_active = rerank_wanted and reranker is not None
        rerank_candidates = (
            (reranker.candidates if reranker is not None else 0)
            if params.rerank_candidates is None
            else params.rerank_candidates
        )
        # When reranking, pull a larger candidate pool for the cross-encoder to
        # reorder, then truncate back to top_k after blending.
        candidate_k = max(top_k, rerank_candidates) if rerank_active else top_k

        retriever_id, collection = params.retriever, params.collection
        if retriever_id is None:
            default = default_collection()
            retriever_id, collection = default.retriever, collection or default.remote_id or None
        chunks = self.retrievers.get(retriever_id).retrieve(
            question,
            collection=collection,
            limit=candidate_k,
            options=params.options,
        )
        logger.info(
            "Retrieved %s chunks from %s top_k=%s candidates=%s collection=%s",
            len(chunks),
            retriever_id,
            top_k,
            candidate_k,
            params.collection,
        )

        # Point source links at their public form before anything shows or
        # stores them (sources, history, the answer cache).
        rewrite_chunk_links(chunks)

        # Snapshot the pre-rerank top_k before apply_rerank mutates the records
        # in place (it rewrites score/citation_id during blending).
        baseline = [copy.deepcopy(chunk) for chunk in chunks[:top_k]] if rerank_active else []
        return RetrievalCandidates(
            candidates=chunks,
            baseline=baseline,
            rerank_active=rerank_active,
            rerank_weight=rerank_weight,
            resolved_top_k=top_k,
        )

    def apply_rerank(self, question: str, candidates: RetrievalCandidates) -> list[Snippet]:
        """Blend in the cross-encoder (when active) and truncate to top_k."""
        chunks = self._maybe_rerank(
            question,
            candidates.candidates,
            candidates.rerank_active,
            candidates.rerank_weight,
            candidates.resolved_top_k,
        )
        if chunks:
            logger.debug(
                "Top retrieved: %s",
                [
                    {"citation_id": chunk.citation_id, "title": chunk.metadata.get("title"), "score": round(chunk.score, 3)}
                    for chunk in chunks[:5]
                ],
            )
        return chunks

    def apply_rerank_iter(self, question: str, candidates: RetrievalCandidates):
        """Streaming variant of :meth:`apply_rerank` for the SSE endpoint.

        Yields ``("eta", seed_seconds | None)`` once up front, then
        ``("progress", done, total, elapsed)`` per batch, and finally
        ``("result", chunks, rerank_seconds)``. The seed comes from the cross-run
        ETA estimator (``None`` on the first ever run) and the measured duration
        feeds back into it so later runs start with a sharper estimate.
        """
        if not candidates.rerank_active or not candidates.candidates:
            yield ("result", candidates.candidates[: candidates.resolved_top_k], 0.0)
            return

        texts = [record.text for record in candidates.candidates]
        yield ("eta", self._rerank_eta.seed_seconds(texts))

        started = time.perf_counter()
        result: list[Snippet] = []
        for event in self.reranker.rerank_iter(
            question, candidates.candidates, candidates.rerank_weight, candidates.resolved_top_k
        ):
            if event[0] == "result":
                result = event[1]
            else:
                yield event
        elapsed = time.perf_counter() - started
        self._rerank_eta.update(elapsed, texts)
        logger.info(
            "Reranked %s candidates to %s chunks weight=%.2f model=%s elapsed=%.2fs",
            len(candidates.candidates),
            len(result),
            candidates.rerank_weight,
            self.reranker.config.model,
            elapsed,
        )
        if result:
            logger.debug(
                "Top retrieved: %s",
                [
                    {"citation_id": chunk.citation_id, "title": chunk.metadata.get("title"), "score": round(chunk.score, 3)}
                    for chunk in result[:5]
                ],
            )
        yield ("result", result, elapsed)

    def _maybe_rerank(
        self,
        question: str,
        chunks: list[Snippet],
        rerank_active: bool,
        weight: float,
        top_k: int,
    ) -> list[Snippet]:
        if not rerank_active or not chunks:
            return chunks[:top_k]
        started = time.perf_counter()
        reranked = self.reranker.rerank(question, chunks, weight, top_k)
        logger.info(
            "Reranked %s candidates to %s chunks weight=%.2f model=%s elapsed=%.2fs",
            len(chunks),
            len(reranked),
            weight,
            self.reranker.config.model,
            time.perf_counter() - started,
        )
        return reranked

    def close(self) -> None:
        self.retrievers.close()
