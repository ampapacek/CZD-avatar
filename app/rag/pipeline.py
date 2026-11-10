from __future__ import annotations

import copy
import logging
import time
from contextlib import nullcontext
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app.config import Settings
from app.analytics import bind_context, current_context
from app.models import ChatResponse, RetrievedChunk, Source
from app.rag.answer_cleanup import strip_model_source_list
from app.retrieval.local.catalog import save_chunk_catalog
from app.retrieval.local.chunking import chunk_documents
from app.retrieval.local.documents import load_documents
from app.rag.links import rewrite_chunk_links
from app.retrieval.local.embeddings import SentenceTransformerEmbeddings
from app.rag.llm import OpenAICompatibleLLM
from app.rag.llm_providers import (
    available_llm_providers,
    provider_api_key,
    provider_concurrency_limits,
    provider_preset,
    resolve_llm_provider,
)
from app.retrieval.msearch import MSearchRetriever
from app.rag.reranker import CrossEncoderReranker, RerankEtaEstimator
from app.retrieval.local.hybrid import HybridRetriever
from app.rag.token_budget import (
    PromptBudgetConfig,
    conversation_history_tokens,
    estimate_text_tokens,
    prepare_prompt_budget,
    truncate_text_to_token_limit,
)
from app.retrieval.local.vector_store import QdrantVectorStore

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class ConversationContext:
    """What one turn sends of the conversation, and what the client should drop.

    ``folded_message_count`` is how many of the uploaded messages were folded
    into ``summary`` on this turn. The client advances its own compaction marker
    by that many so it stops uploading them.
    """

    history: list[dict[str, str]]
    summary: str | None = None
    folded_message_count: int = 0
    warning: str | None = None


@dataclass
class RetrievalCandidates:
    """First-stage retrieval result, before the cross-encoder reorders it.

    Splitting retrieval from reranking lets the streaming endpoint show the
    first-stage ``baseline`` immediately and swap in the reranked order once the
    (slower) cross-encoder finishes.
    """

    candidates: list[dict[str, Any]] = field(default_factory=list)
    # Pre-rerank top_k snapshot (deep-copied so later blending can't mutate it).
    # Empty when reranking is inactive.
    baseline: list[dict[str, Any]] = field(default_factory=list)
    rerank_active: bool = False
    rerank_weight: float = 0.0
    resolved_top_k: int = 0


def _clean_retrieval_query(text: str) -> str:
    query = " ".join((text or "").split()).strip()
    if len(query) >= 2 and query[0] == query[-1] and query[0] in {'"', "'", "`"}:
        query = query[1:-1].strip()
    for prefix in ("Dotaz:", "Query:", "Search query:", "Vyhledávací dotaz:"):
        if query.lower().startswith(prefix.lower()):
            query = query[len(prefix) :].strip()
    return query


class RAGPipeline:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._embeddings: SentenceTransformerEmbeddings | None = None
        self._vector_store: QdrantVectorStore | None = None
        self._retriever: HybridRetriever | None = None
        self._msearch_retriever: MSearchRetriever | None = None
        self._reranker: CrossEncoderReranker | None = None
        self._rerank_eta = RerankEtaEstimator()
        self._llm: OpenAICompatibleLLM | None = None

    @property
    def embeddings(self) -> SentenceTransformerEmbeddings:
        if self._embeddings is None:
            logger.info("Loading embedding model: %s", self.settings.embedding_model)
            self._embeddings = SentenceTransformerEmbeddings(self.settings.embedding_model)
        return self._embeddings

    @property
    def vector_store(self) -> QdrantVectorStore:
        if self._vector_store is None:
            self._vector_store = QdrantVectorStore(
                collection=self.settings.qdrant_collection,
                vector_size=self.embeddings.dimension,
                path=self.settings.qdrant_path,
                url=self.settings.qdrant_url or None,
            )
            self._vector_store.ensure_collection(reset=False)
        return self._vector_store

    @property
    def retriever(self) -> HybridRetriever:
        if self._retriever is None:
            self._retriever = HybridRetriever(self.embeddings, self.vector_store, self.settings.chunk_catalog_path)
        return self._retriever

    @property
    def msearch_retriever(self) -> MSearchRetriever:
        if self._msearch_retriever is None:
            self._msearch_retriever = MSearchRetriever(self.settings)
        return self._msearch_retriever

    @property
    def reranker(self) -> CrossEncoderReranker:
        if self._reranker is None:
            self._reranker = CrossEncoderReranker(
                self.settings.reranker_model,
                max_length=self.settings.reranker_max_length,
                batch_size=self.settings.reranker_batch_size,
                device=self.settings.reranker_device,
            )
        return self._reranker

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

    def ingest(self, path: Path, reset: bool = True) -> dict[str, Any]:
        logger.info("Starting ingestion from %s", path)
        documents = load_documents(path)
        chunks = chunk_documents(documents, self.settings.chunk_size, self.settings.chunk_overlap)
        self.vector_store.ensure_collection(reset=reset)
        embeddings = self.embeddings.embed_texts([chunk.text for chunk in chunks]) if chunks else []
        if chunks:
            self.vector_store.upsert_chunks(chunks, embeddings)
        save_chunk_catalog(self.settings.chunk_catalog_path, chunks)
        self._retriever = None
        logger.info("Ingestion complete: %s documents, %s chunks", len(documents), len(chunks))
        return {
            "documents_loaded": len(documents),
            "chunks_indexed": len(chunks),
            "collection": self.settings.qdrant_collection,
        }

    def retrieve(
        self,
        question: str,
        top_k: int | None = None,
        dense_weight: float = 0.7,
        bm25_weight: float = 0.3,
        min_score: float | None = None,
        min_relative_score: float | None = None,
        retrieval_backend: str | None = None,
        llm_provider: str | None = None,
        msearch_collection: str | None = None,
        msearch_mode: str | None = None,
        msearch_min_confidence: float | None = None,
        msearch_rescore: bool | None = None,
        rerank_enabled: bool | None = None,
        rerank_weight: float | None = None,
        rerank_candidates: int | None = None,
        timings: dict[str, float | None] | None = None,
    ) -> list[dict[str, Any]]:
        chunks, _ = self.retrieve_with_baseline(
            question,
            top_k,
            dense_weight=dense_weight,
            bm25_weight=bm25_weight,
            min_score=min_score,
            min_relative_score=min_relative_score,
            retrieval_backend=retrieval_backend,
            llm_provider=llm_provider,
            msearch_collection=msearch_collection,
            msearch_mode=msearch_mode,
            msearch_min_confidence=msearch_min_confidence,
            msearch_rescore=msearch_rescore,
            rerank_enabled=rerank_enabled,
            rerank_weight=rerank_weight,
            rerank_candidates=rerank_candidates,
            timings=timings,
        )
        return chunks

    def retrieve_with_baseline(
        self,
        question: str,
        top_k: int | None = None,
        dense_weight: float = 0.7,
        bm25_weight: float = 0.3,
        min_score: float | None = None,
        min_relative_score: float | None = None,
        retrieval_backend: str | None = None,
        llm_provider: str | None = None,
        msearch_collection: str | None = None,
        msearch_mode: str | None = None,
        msearch_min_confidence: float | None = None,
        msearch_rescore: bool | None = None,
        rerank_enabled: bool | None = None,
        rerank_weight: float | None = None,
        rerank_candidates: int | None = None,
        timings: dict[str, float | None] | None = None,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Retrieve chunks and, when reranking is active, the pre-rerank ordering.

        The second list is the top_k the user would have seen without the local
        cross-encoder (a snapshot taken before blending), so the UI can show the
        two orderings side by side. It is empty when local reranking is inactive.
        Note that when ``msearch_rescore`` is on, the candidate pool is already
        cross-encoder-reordered by mSearch, so the baseline reflects that order and
        the local rerank only shows what it adds on top.
        """
        retrieval_started = time.perf_counter()
        candidates = self.retrieve_candidates(
            question,
            top_k,
            dense_weight=dense_weight,
            bm25_weight=bm25_weight,
            min_score=min_score,
            min_relative_score=min_relative_score,
            retrieval_backend=retrieval_backend,
            llm_provider=llm_provider,
            msearch_collection=msearch_collection,
            msearch_mode=msearch_mode,
            msearch_min_confidence=msearch_min_confidence,
            msearch_rescore=msearch_rescore,
            rerank_enabled=rerank_enabled,
            rerank_weight=rerank_weight,
            rerank_candidates=rerank_candidates,
        )
        retrieval_seconds = time.perf_counter() - retrieval_started
        rerank_started = time.perf_counter()
        reranked = self.apply_rerank(question, candidates)
        rerank_seconds = time.perf_counter() - rerank_started if candidates.rerank_active else None
        if timings is not None:
            timings.update(retrieval_seconds=retrieval_seconds, rerank_seconds=rerank_seconds)
        return reranked, candidates.baseline

    def retrieve_candidates(
        self,
        question: str,
        top_k: int | None = None,
        dense_weight: float = 0.7,
        bm25_weight: float = 0.3,
        min_score: float | None = None,
        min_relative_score: float | None = None,
        retrieval_backend: str | None = None,
        llm_provider: str | None = None,
        msearch_collection: str | None = None,
        msearch_mode: str | None = None,
        msearch_min_confidence: float | None = None,
        msearch_rescore: bool | None = None,
        rerank_enabled: bool | None = None,
        rerank_weight: float | None = None,
        rerank_candidates: int | None = None,
    ) -> RetrievalCandidates:
        """Run only the first stage and snapshot the pre-rerank top_k.

        Reranking is deferred to :meth:`apply_rerank` so callers (e.g. the
        streaming endpoint) can surface the baseline before the cross-encoder runs.
        """
        resolved_top_k = self.settings.top_k if top_k is None else top_k
        resolved_backend = retrieval_backend or self.settings.retrieval_backend
        resolved_min_score = self.settings.min_score if min_score is None else min_score
        resolved_min_relative_score = (
            self.settings.min_relative_score if min_relative_score is None else min_relative_score
        )
        effective_msearch_collection = msearch_collection or self.settings.msearch_collection
        if resolved_top_k <= 0:
            logger.info(
                "Retrieved 0 chunks for top_k=%s; retrieval disabled",
                resolved_top_k,
            )
            return RetrievalCandidates()

        resolved_rerank_weight = self.settings.reranker_weight if rerank_weight is None else rerank_weight
        rerank_active = (
            self.settings.reranker_enabled if rerank_enabled is None else rerank_enabled
        ) and resolved_rerank_weight > 0
        resolved_candidates = self.settings.reranker_candidates if rerank_candidates is None else rerank_candidates
        # When reranking, pull a larger candidate pool for the cross-encoder to
        # reorder, then truncate back to top_k after blending.
        candidate_k = max(resolved_top_k, resolved_candidates) if rerank_active else resolved_top_k

        if resolved_backend == "msearch":
            resolved_msearch_rescore = (
                self.settings.msearch_rescore if msearch_rescore is None else msearch_rescore
            )
            chunks = self.msearch_retriever.retrieve(
                question,
                candidate_k,
                collection_id=effective_msearch_collection,
                mode=msearch_mode,
                min_confidence=msearch_min_confidence,
                min_score=resolved_min_score,
                min_relative_score=resolved_min_relative_score,
                rescore_method="cross_encoder" if resolved_msearch_rescore else None,
            )
            logger.info(
                "Retrieved %s chunks from mSearch top_k=%s candidates=%s collection=%s mode=%s min_confidence=%s rescore=%s",
                len(chunks),
                resolved_top_k,
                candidate_k,
                effective_msearch_collection,
                msearch_mode or self.settings.msearch_mode,
                self.settings.msearch_min_confidence if msearch_min_confidence is None else msearch_min_confidence,
                "cross_encoder" if resolved_msearch_rescore else "none",
            )
        elif resolved_backend == "local":
            chunks = self.retriever.retrieve(
                question,
                candidate_k,
                dense_weight=dense_weight,
                bm25_weight=bm25_weight,
                min_score=resolved_min_score,
                min_relative_score=resolved_min_relative_score,
            )
            logger.info(
                "Retrieved %s chunks top_k=%s dense_weight=%.3f bm25_weight=%.3f min_score=%s min_relative_score=%s",
                len(chunks),
                resolved_top_k,
                dense_weight,
                bm25_weight,
                resolved_min_score,
                resolved_min_relative_score,
            )
        else:
            raise RuntimeError(f"Unknown retrieval backend: {resolved_backend}")

        # Point source links at their public form before anything shows or
        # stores them (sources, history, the answer cache).
        rewrite_chunk_links(chunks)

        # Snapshot the pre-rerank top_k before apply_rerank mutates the records
        # in place (it rewrites score/citation_id during blending).
        baseline = [copy.deepcopy(chunk) for chunk in chunks[:resolved_top_k]] if rerank_active else []
        return RetrievalCandidates(
            candidates=chunks,
            baseline=baseline,
            rerank_active=rerank_active,
            rerank_weight=resolved_rerank_weight,
            resolved_top_k=resolved_top_k,
        )

    def apply_rerank(self, question: str, candidates: RetrievalCandidates) -> list[dict[str, Any]]:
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
                    {
                        "citation_id": chunk.get("citation_id"),
                        "title": chunk.get("metadata", {}).get("title"),
                        "score": round(float(chunk.get("score") or 0.0), 3),
                    }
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

        texts = [record.get("text", "") for record in candidates.candidates]
        yield ("eta", self._rerank_eta.seed_seconds(texts))

        started = time.perf_counter()
        result: list[dict[str, Any]] = []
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
            self.settings.reranker_model,
            elapsed,
        )
        if result:
            logger.debug(
                "Top retrieved: %s",
                [
                    {
                        "citation_id": chunk.get("citation_id"),
                        "title": chunk.get("metadata", {}).get("title"),
                        "score": round(float(chunk.get("score") or 0.0), 3),
                    }
                    for chunk in result[:5]
                ],
            )
        yield ("result", result, elapsed)

    def _maybe_rerank(
        self,
        question: str,
        chunks: list[dict[str, Any]],
        rerank_active: bool,
        weight: float,
        top_k: int,
    ) -> list[dict[str, Any]]:
        if not rerank_active or not chunks:
            return chunks[:top_k]
        started = time.perf_counter()
        reranked = self.reranker.rerank(question, chunks, weight, top_k)
        logger.info(
            "Reranked %s candidates to %s chunks weight=%.2f model=%s elapsed=%.2fs",
            len(chunks),
            len(reranked),
            weight,
            self.settings.reranker_model,
            time.perf_counter() - started,
        )
        return reranked

    def chat(
        self,
        question: str,
        length: str,
        placeholder_defs: dict[str, Any] | None = None,
        selections: dict[str, str] | None = None,
        system_prompt: str | None = None,
        user_prompt_template: str | None = None,
        conversation_history: list[dict[str, str]] | None = None,
        conversation_summary: str | None = None,
        top_k: int | None = None,
        model: str | None = None,
        llm_api_key: str | None = None,
        llm_base_url: str | None = None,
        llm_provider: str | None = None,
        context_window_tokens: int | None = None,
        output_token_budget_short: int | None = None,
        output_token_budget_medium: int | None = None,
        output_token_budget_long: int | None = None,
        min_prompt_chunks: int | None = None,
        token_budget_safety_margin: float | None = None,
        conversation_summary_trigger_tokens: int | None = None,
        dense_weight: float = 0.7,
        bm25_weight: float = 0.3,
        min_score: float | None = None,
        min_relative_score: float | None = None,
        retrieval_backend: str | None = None,
        msearch_collection: str | None = None,
        msearch_mode: str | None = None,
        msearch_min_confidence: float | None = None,
        msearch_rescore: bool | None = None,
        rerank_enabled: bool | None = None,
        rerank_weight: float | None = None,
        rerank_candidates: int | None = None,
        rewrite_query_for_retrieval: bool = False,
        retrieval_query_override: str | None = None,
        use_retrieval_query_for_answer: bool = False,
        reasoning: dict[str, object] | None = None,
        use_sources: bool = True,
    ) -> ChatResponse:
        started = time.perf_counter()
        resolved_model = model or self.llm.model
        use_sources = self.retrieval_enabled(use_sources=use_sources, top_k=top_k)
        budget_config = PromptBudgetConfig.from_settings(
            self.settings,
            context_window_tokens=context_window_tokens,
            output_token_budget_short=output_token_budget_short,
            output_token_budget_medium=output_token_budget_medium,
            output_token_budget_long=output_token_budget_long,
            min_prompt_chunks=min_prompt_chunks,
            token_budget_safety_margin=token_budget_safety_margin,
            conversation_summary_trigger_tokens=conversation_summary_trigger_tokens,
        )
        if not use_retrieval_query_for_answer:
            self.preflight_chat_prompt(
                question=question,
                length=length,
                model=resolved_model,
                budget_config=budget_config,
                placeholder_defs=placeholder_defs,
                selections=selections,
                system_prompt=system_prompt,
                user_prompt_template=user_prompt_template,
            )
        elif retrieval_query_override is not None:
            self.preflight_chat_prompt(
                question=retrieval_query_override,
                length=length,
                model=resolved_model,
                budget_config=budget_config,
                placeholder_defs=placeholder_defs,
                selections=selections,
                system_prompt=system_prompt,
                user_prompt_template=user_prompt_template,
            )
        conversation = self._resolve_conversation_context(
            conversation_history or [],
            conversation_summary=conversation_summary,
            model=resolved_model,
            length=length,
            budget_config=budget_config,
            api_key=llm_api_key,
            base_url=llm_base_url,
        )
        if retrieval_query_override is None:
            rewrite_attempted = self.should_rewrite_query_for_retrieval(
                question,
                conversation_history=conversation_history or [],
                enabled=rewrite_query_for_retrieval,
                model=resolved_model,
                use_sources=use_sources,
            )
            rewrite_skip_reason = (
                None
                if rewrite_attempted
                else self.query_rewrite_skip_reason(
                    question,
                    conversation_history=conversation_history or [],
                    enabled=rewrite_query_for_retrieval,
                    model=resolved_model,
                    use_sources=use_sources,
                )
            )
            retrieval_query = self.rewrite_query_for_retrieval(
                question,
                conversation_history=conversation_history or [],
                conversation_summary=conversation_summary,
                enabled=rewrite_query_for_retrieval,
                model=resolved_model,
                api_key=llm_api_key,
                base_url=llm_base_url,
                use_sources=use_sources,
            )
        else:
            rewrite_attempted = False
            rewrite_skip_reason = None
            retrieval_query = _clean_retrieval_query(retrieval_query_override)
            if not retrieval_query:
                raise ValueError("Retrieval query must not be empty.")
        answer_question = retrieval_query if use_retrieval_query_for_answer else question
        retrieval_timings: dict[str, float | None] = {}
        retrieved, baseline_retrieved = self.retrieve_with_baseline(
            retrieval_query,
            top_k if use_sources else 0,
            dense_weight=dense_weight,
            bm25_weight=bm25_weight,
            min_score=min_score,
            min_relative_score=min_relative_score,
            retrieval_backend=retrieval_backend,
            llm_provider=llm_provider,
            msearch_collection=msearch_collection,
            msearch_mode=msearch_mode,
            msearch_min_confidence=msearch_min_confidence,
            msearch_rescore=msearch_rescore,
            rerank_enabled=rerank_enabled,
            rerank_weight=rerank_weight,
            rerank_candidates=rerank_candidates,
            timings=retrieval_timings,
        )
        retrieval_seconds = retrieval_timings.get("retrieval_seconds") or 0.0
        rerank_seconds = retrieval_timings.get("rerank_seconds")
        prompt_prepare_started = time.perf_counter()
        budget = prepare_prompt_budget(
            question=answer_question,
            retrieved_chunks=retrieved,
            length=length,
            model=resolved_model,
            config=budget_config,
            placeholder_defs=placeholder_defs,
            selections=selections,
            conversation_history=conversation.history,
            conversation_summary=conversation.summary,
            system_prompt=system_prompt,
            user_prompt_template=user_prompt_template,
        )
        if conversation.warning:
            budget.warnings.append(conversation.warning)
        budget.conversation_summary_used = bool(conversation.summary)
        prompt_prepare_seconds = time.perf_counter() - prompt_prepare_started
        generation_started = time.perf_counter()
        # Only the answering call carries the reasoning parameter: the query
        # rewrite and the conversation summary are utility calls where reasoning
        # would be paid for and thrown away.
        generation = self.llm.generate(
            budget.messages,
            model=resolved_model,
            api_key=llm_api_key,
            base_url=llm_base_url,
            reasoning=reasoning,
        )
        answer = strip_model_source_list(generation.answer)
        generation_seconds = time.perf_counter() - generation_started
        upstream_model = generation.model or resolved_model
        elapsed = time.perf_counter() - started
        logger.info(
            "Generated answer length=%s model=%s response_time=%.2fs answer_chars=%s",
            length,
            resolved_model,
            elapsed,
            len(answer),
        )
        return ChatResponse(
            answer=answer,
            original_question=question,
            retrieval_query=retrieval_query,
            answer_question=answer_question,
            retrieval_query_was_rewritten=retrieval_query != question,
            retrieval_query_rewrite_attempted=rewrite_attempted,
            retrieval_query_rewrite_skip_reason=rewrite_skip_reason,
            sources=[_source_from_chunk(chunk) for chunk in budget.used_chunks],
            retrieved_chunks=[_retrieved_chunk_from_record(chunk) for chunk in budget.used_chunks],
            used_chunks=[_retrieved_chunk_from_record(chunk) for chunk in budget.used_chunks],
            omitted_chunks=[_retrieved_chunk_from_record(chunk) for chunk in budget.omitted_chunks],
            baseline_chunks=[_retrieved_chunk_from_record(chunk) for chunk in baseline_retrieved],
            token_budget=budget.metadata(),
            chunk_budget_warnings=budget.warnings,
            conversation_summary=conversation.summary,
            conversation_folded_message_count=conversation.folded_message_count,
            reasoning=generation.reasoning,
            model=resolved_model,
            upstream_model=upstream_model,
            response_time_seconds=round(elapsed, 3),
            retrieval_time_seconds=round(retrieval_seconds, 3),
            prompt_prepare_time_seconds=round(prompt_prepare_seconds, 3),
            rerank_time_seconds=round(rerank_seconds, 3) if rerank_seconds is not None else None,
            generation_time_seconds=round(generation_seconds, 3),
        )

    def build_chat_prompt(
        self,
        *,
        question: str,
        retrieved: list[dict[str, Any]],
        length: str,
        model: str,
        placeholder_defs: dict[str, Any] | None = None,
        selections: dict[str, str] | None = None,
        system_prompt: str | None = None,
        user_prompt_template: str | None = None,
        conversation_history: list[dict[str, str]] | None = None,
        conversation_summary: str | None = None,
        llm_api_key: str | None = None,
        llm_base_url: str | None = None,
        budget_config: PromptBudgetConfig | None = None,
    ):
        resolved_config = budget_config or PromptBudgetConfig.from_settings(self.settings)
        conversation = self._resolve_conversation_context(
            conversation_history or [],
            conversation_summary=conversation_summary,
            model=model,
            length=length,
            budget_config=resolved_config,
            api_key=llm_api_key,
            base_url=llm_base_url,
        )
        budget = prepare_prompt_budget(
            question=question,
            retrieved_chunks=retrieved,
            length=length,
            model=model,
            config=resolved_config,
            placeholder_defs=placeholder_defs,
            selections=selections,
            conversation_history=conversation.history,
            conversation_summary=conversation.summary,
            system_prompt=system_prompt,
            user_prompt_template=user_prompt_template,
        )
        if conversation.warning:
            budget.warnings.append(conversation.warning)
        budget.conversation_summary_used = bool(conversation.summary)
        return budget, conversation

    def preflight_chat_prompt(
        self,
        *,
        question: str,
        length: str,
        model: str,
        budget_config: PromptBudgetConfig,
        placeholder_defs: dict[str, Any] | None = None,
        selections: dict[str, str] | None = None,
        system_prompt: str | None = None,
        user_prompt_template: str | None = None,
    ) -> None:
        """Reject a current prompt that cannot fit before doing any remote work.

        Conversation history is intentionally excluded here. It may still fit
        after the normal rolling-summary compaction. The final budget check in
        ``build_chat_prompt`` validates that complete, possibly compacted prompt.
        """

        prepare_prompt_budget(
            question=question,
            retrieved_chunks=[],
            length=length,
            model=model,
            config=budget_config,
            placeholder_defs=placeholder_defs,
            selections=selections,
            conversation_history=[],
            conversation_summary=None,
            system_prompt=system_prompt,
            user_prompt_template=user_prompt_template,
        )

    def rewrite_query_for_retrieval(
        self,
        question: str,
        *,
        conversation_history: list[dict[str, str]] | None,
        conversation_summary: str | None,
        enabled: bool,
        model: str,
        api_key: str | None,
        base_url: str | None,
        use_sources: bool = True,
    ) -> str:
        clean_question = question.strip()
        if not self.should_rewrite_query_for_retrieval(
            clean_question,
            conversation_history=conversation_history,
            enabled=enabled,
            model=model,
            use_sources=use_sources,
        ):
            return clean_question

        context_parts: list[str] = []
        clean_summary = (conversation_summary or "").strip()
        if clean_summary:
            context_parts.append(f"Shrnutí konverzace:\n{clean_summary}")

        recent_turns = []
        for turn in conversation_history[-8:]:
            role = turn.get("role")
            content = (turn.get("content") or "").strip()
            if role in {"user", "assistant"} and content:
                label = "Uživatel" if role == "user" else "Avatar"
                recent_turns.append(f"{label}: {content}")
        if recent_turns:
            context_parts.append("Nedávné zprávy:\n" + "\n".join(recent_turns))
        if not context_parts:
            return clean_question

        messages = [
            {
                "role": "system",
                "content": (
                    "Rewrite the latest user message into one standalone search query for document retrieval. "
                    "Use only the provided conversation context. Include relevant names, events, dates, places, "
                    "and concepts only when they appear in the context or are directly referred to by the latest "
                    "message. Do not answer the question. Do not add outside facts or assumptions. Keep the same "
                    "language as the latest user message. Return only the query text. If the latest message is "
                    "already standalone, return it unchanged."
                ),
            },
            {
                "role": "user",
                "content": "\n\n".join(context_parts) + f"\n\nNejnovější zpráva uživatele:\n{clean_question}",
            },
        ]
        try:
            context = current_context()
            manager = bind_context(context, purpose="query_rewrite") if context else nullcontext()
            with manager:
                generation = self.llm.generate(messages, model=model, api_key=api_key, base_url=base_url)
        except Exception as exc:
            logger.warning("Retrieval query rewrite failed: %s", exc)
            return clean_question

        rewritten = _clean_retrieval_query(generation.answer)
        if not rewritten:
            return clean_question
        return rewritten

    def retrieval_enabled(self, *, use_sources: bool, top_k: int | None) -> bool:
        """Whether a request retrieves at all: "Bez zdrojů" and top_k=0 are the same."""

        resolved_top_k = self.settings.top_k if top_k is None else top_k
        return use_sources and resolved_top_k > 0

    def should_rewrite_query_for_retrieval(
        self,
        question: str,
        *,
        conversation_history: list[dict[str, str]] | None,
        enabled: bool,
        model: str | None,
        use_sources: bool = True,
    ) -> bool:
        """Return whether a conversation message needs the extra LLM rewrite.

        First turns are already standalone. Very long later turns are treated as
        self-contained too: rewriting them duplicates a large input and can be
        slower than the answer call itself. Retrieval still runs with the
        original text when this returns false.
        """

        return self.query_rewrite_skip_reason(
            question,
            conversation_history=conversation_history,
            enabled=enabled,
            model=model,
            use_sources=use_sources,
        ) is None

    def query_rewrite_skip_reason(
        self,
        question: str,
        *,
        conversation_history: list[dict[str, str]] | None,
        enabled: bool,
        model: str | None,
        use_sources: bool = True,
    ) -> str | None:
        """Explain why the optional conversation query rewrite will not run."""

        clean_question = question.strip()
        # The rewrite only serves retrieval; with retrieval off ("Bez zdrojů" or
        # top_k=0) there is nothing to search.
        if not use_sources:
            return "no_sources"
        if not enabled:
            return "disabled"
        if not clean_question:
            return "empty_question"
        if not conversation_history:
            return "no_conversation_history"
        if estimate_text_tokens(clean_question, model) >= self.settings.conversation_query_rewrite_max_tokens:
            return "question_too_long"
        return None

    def close(self) -> None:
        if self._vector_store is not None:
            logger.info("Closing vector store")
            self._vector_store.close()
            self._vector_store = None

    def _resolve_conversation_context(
        self,
        history: list[dict[str, str]],
        *,
        conversation_summary: str | None,
        model: str,
        length: str,
        budget_config: PromptBudgetConfig,
        api_key: str | None,
        base_url: str | None,
    ) -> ConversationContext:
        """Decide what of the conversation goes into this turn's prompt.

        The live tail is compacted only when it crosses the adaptive token
        trigger or the configured message-count trigger. Prompt packing pressure
        alone never invokes the summariser. After compaction, the immediately
        preceding complete turn is retained, followed by as many additional
        recent complete turns as fit the token-aware target and six-message cap.
        """

        clean_summary = (conversation_summary or "").strip() or None
        clean_history, to_fold, retained = self._conversation_compaction_plan(
            history,
            model=model,
            length=length,
            budget_config=budget_config,
        )
        if not to_fold:
            return ConversationContext(history=clean_history, summary=clean_summary)

        try:
            summary = self._summarize_conversation(
                to_fold,
                previous_summary=clean_summary,
                model=model,
                target_tokens=budget_config.conversation_summary_target_tokens(length),
                api_key=api_key,
                base_url=base_url,
            )
        except Exception as exc:
            # Compaction is an optimisation: on failure fall back to sending the
            # tail as it is rather than losing the turn.
            if clean_summary:
                return ConversationContext(
                    history=clean_history,
                    summary=clean_summary,
                    warning=(
                        "Conversation compression failed; the previous compressed summary "
                        f"was used instead: {exc}"
                    ),
                )
            return ConversationContext(
                history=clean_history,
                summary=None,
                warning=f"Conversation compression failed; raw recent history was used instead: {exc}",
            )

        return ConversationContext(
            history=retained,
            summary=summary,
            folded_message_count=len(to_fold),
        )

    def conversation_compaction_needed(
        self,
        history: list[dict[str, str]],
        *,
        model: str,
        length: str,
        budget_config: PromptBudgetConfig,
    ) -> bool:
        """Whether resolving this live tail will make a summarisation call."""

        _, to_fold, _ = self._conversation_compaction_plan(
            history,
            model=model,
            length=length,
            budget_config=budget_config,
        )
        return bool(to_fold)

    def _conversation_compaction_plan(
        self,
        history: list[dict[str, str]],
        *,
        model: str,
        length: str,
        budget_config: PromptBudgetConfig,
    ) -> tuple[list[dict[str, str]], list[dict[str, str]], list[dict[str, str]]]:
        clean_history = [
            {"role": turn.get("role", ""), "content": turn.get("content") or ""}
            for turn in history
            if turn.get("role") in {"user", "assistant"} and (turn.get("content") or "").strip()
        ]
        history_tokens = conversation_history_tokens(clean_history, model)
        trigger_tokens = budget_config.effective_conversation_trigger_tokens(length)
        if (
            history_tokens <= trigger_tokens
            and len(clean_history) <= budget_config.conversation_summary_trigger_messages
        ):
            return clean_history, [], clean_history

        if len(clean_history) <= 2:
            # The latest complete turn is deliberately verbatim even when it is
            # unusually large; there is no older context that can be folded.
            return clean_history, [], clean_history

        max_keep = min(budget_config.conversation_recent_messages, 6, len(clean_history))
        target_tokens = min(trigger_tokens // 4, max(1, history_tokens // 2))
        keep_count = 2 if len(clean_history) >= 2 else 1
        while keep_count + 2 <= max_keep:
            candidate = clean_history[-(keep_count + 2) :]
            if conversation_history_tokens(candidate, model) > target_tokens:
                break
            keep_count += 2

        retained = clean_history[-keep_count:]
        to_fold = clean_history[:-keep_count]
        return clean_history, to_fold, retained

    def _summarize_conversation(
        self,
        messages_to_fold: list[dict[str, str]],
        *,
        previous_summary: str | None,
        model: str,
        target_tokens: int,
        api_key: str | None,
        base_url: str | None,
    ) -> str:
        """Fold `messages_to_fold` into `previous_summary` and return the result.

        Incremental on purpose: the model sees the summary so far plus only the
        turns being folded now, not the whole transcript. Cost stays flat as the
        conversation grows, and nothing already folded is re-read.
        """

        turns = []
        for turn in messages_to_fold:
            role = turn.get("role")
            content = (turn.get("content") or "").strip()
            if role in {"user", "assistant"} and content:
                label = "Uživatel" if role == "user" else "Avatar"
                turns.append(f"{label}: {content}")
        sections = []
        if previous_summary:
            sections.append(f"Dosavadní shrnutí:\n{previous_summary}")
        sections.append("Nové zprávy k zahrnutí:\n" + "\n\n".join(turns))
        messages = [
            {
                "role": "system",
                "content": (
                    "Compress the conversation for a RAG assistant. Rewrite the previous summary and the "
                    "new messages into one coherent replacement summary. Do not append a new section to "
                    "the previous summary. Remove repetition and outdated details, consolidate overlapping "
                    "information, and keep everything from the previous summary that is still relevant. "
                    "Preserve user preferences, unresolved references, named entities, constraints, and "
                    "commitments from previous answers. Do not invent facts. Write a concise Czech summary "
                    "unless the conversation is clearly in another language. Put the newest and most "
                    "important information first so it survives the hard output limit. "
                    f"Keep the merged summary below approximately {target_tokens} tokens."
                ),
            },
            {
                "role": "user",
                "content": "\n\n".join(sections),
            },
        ]
        context = current_context()
        manager = bind_context(context, purpose="conversation_summary") if context else nullcontext()
        with manager:
            generation = self.llm.generate(messages, model=model, api_key=api_key, base_url=base_url)
        return truncate_text_to_token_limit(generation.answer, target_tokens, model)


def _retrieved_chunk_from_record(record: dict[str, Any]) -> RetrievedChunk:
    return RetrievedChunk(
        citation_id=record.get("citation_id", ""),
        chunk_id=record.get("chunk_id", ""),
        text=record.get("text", ""),
        metadata=record.get("metadata", {}),
        score=float(record.get("score") or 0.0),
        dense_score=float(record["dense_score"]) if record.get("dense_score") is not None else None,
        bm25_score=float(record["bm25_score"]) if record.get("bm25_score") is not None else None,
        rerank_score=float(record["rerank_score"]) if record.get("rerank_score") is not None else None,
    )


def _source_from_chunk(record: dict[str, Any]) -> Source:
    metadata = record.get("metadata", {})
    return Source(
        citation_id=record.get("citation_id", ""),
        chunk_id=record.get("chunk_id", ""),
        source_kind=metadata.get("source_kind"),
        title=metadata.get("title"),
        source_path=metadata.get("source_path"),
        source_path_display=metadata.get("source_path_display"),
        page_number=metadata.get("page_number"),
        url=metadata.get("url"),
        document_url=metadata.get("document_url"),
        source_url=metadata.get("source_url"),
        source_name=metadata.get("source_name"),
        source_citation=metadata.get("source_citation"),
        score=float(record.get("score") or 0.0),
    )
