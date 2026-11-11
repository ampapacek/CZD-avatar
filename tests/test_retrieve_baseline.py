import unittest

from fastapi.testclient import TestClient

from app import main
from app.api import deps
from app.config import get_settings
from app.retrieval.pipeline import RAGPipeline
from app.retrieval.reranker import RerankerConfig, blend_and_rank
from app.retrieval.base import RetrievalParams, Snippet
from tests.fake_retriever import FakeRetriever, fake_retrievers


def _candidates():
    # Retrieval order is c1 > c2 > ... > c5 by score.
    return [
        Snippet(id=f"c{i}", citation_id=f"Z{i}", text=f"text {i}", metadata={"title": f"Doc {i}"}, score=1.0 - (i - 1) * 0.1)
        for i in range(1, 6)
    ]


# Top 3 of the 5 candidates, with and without the cross-encoder.
RERANKED = RetrievalParams(retriever="local", top_k=3, rerank_enabled=True, rerank_weight=1.0, rerank_candidates=5)
NOT_RERANKED = RetrievalParams(retriever="local", top_k=3, rerank_enabled=False, rerank_weight=0.0)


def _pipeline(reranker) -> RAGPipeline:
    return RAGPipeline(get_settings(), retrievers=fake_retrievers(local=FakeRetriever(_candidates())), reranker=reranker)


class _ReverseReranker:
    """Cross-encoder that strongly disagrees: later candidates score higher."""

    config = RerankerConfig(model="reverse")

    def rerank(self, question, records, weight, top_k):
        scores = [float(index) for index in range(len(records))]
        return blend_and_rank(records, scores, weight, top_k)


class _StreamingReverseReranker(_ReverseReranker):
    """Reverse reranker that also streams one progress event per two records."""

    def rerank_iter(self, question, records, weight, top_k):
        for done in range(2, len(records) + 1, 2):
            yield ("progress", done, len(records), 0.01 * done)
        yield ("progress", len(records), len(records), 0.01 * len(records))
        yield ("result", self.rerank(question, records, weight, top_k))


class ApplyRerankIterTests(unittest.TestCase):
    def test_streams_eta_progress_then_result_and_seeds_estimator(self):
        pipeline = _pipeline(_StreamingReverseReranker())
        candidates = pipeline.retrieve_candidates("q", RERANKED)
        events = list(pipeline.apply_rerank_iter("q", candidates))

        # First event is the up-front ETA seed (None on this first run).
        self.assertEqual(events[0][0], "eta")
        self.assertIsNone(events[0][1])
        # Final event carries the reranked chunks and a measured duration.
        kind, chunks, seconds = events[-1]
        self.assertEqual(kind, "result")
        self.assertEqual(chunks[0].id, "c5")
        self.assertGreaterEqual(seconds, 0.0)
        # The completed run seeds the estimator for next time.
        self.assertIsNotNone(pipeline._rerank_eta.seed_seconds([c.text for c in candidates.candidates]))

    def test_inactive_rerank_yields_only_result(self):
        pipeline = _pipeline(_StreamingReverseReranker())
        candidates = pipeline.retrieve_candidates("q", NOT_RERANKED)
        events = list(pipeline.apply_rerank_iter("q", candidates))
        self.assertEqual([e[0] for e in events], ["result"])
        self.assertEqual([c.id for c in events[0][1]], ["c1", "c2", "c3"])
        self.assertEqual(events[0][2], 0.0)


class RetrieveWithBaselineTests(unittest.TestCase):
    def test_baseline_is_pre_rerank_topk_untouched_by_blending(self):
        pipeline = _pipeline(_ReverseReranker())
        reranked, baseline = pipeline.retrieve_with_baseline("q", RERANKED)
        # Baseline is the first 3 candidates by retrieval score, original order.
        self.assertEqual([chunk.id for chunk in baseline], ["c1", "c2", "c3"])
        # The reranker reverses the pool, so the top reranked chunk is the last candidate.
        self.assertEqual(reranked[0].id, "c5")
        # Baseline is a snapshot taken before blending mutated score/citation_id.
        self.assertEqual(baseline[0].citation_id, "Z1")
        self.assertAlmostEqual(baseline[0].score, 1.0)

    def test_two_phase_baseline_available_before_rerank(self):
        pipeline = _pipeline(_ReverseReranker())
        candidates = pipeline.retrieve_candidates("q", RERANKED)
        # Phase 1 exposes the first-stage top_k before any reranking runs.
        self.assertTrue(candidates.rerank_active)
        self.assertEqual([chunk.id for chunk in candidates.baseline], ["c1", "c2", "c3"])
        # Phase 2 reorders, but the baseline snapshot stays as it was.
        reranked = pipeline.apply_rerank("q", candidates)
        self.assertEqual(reranked[0].id, "c5")
        self.assertEqual([chunk.id for chunk in candidates.baseline], ["c1", "c2", "c3"])

    def test_no_baseline_when_reranking_inactive(self):
        pipeline = _pipeline(_ReverseReranker())
        reranked, baseline = pipeline.retrieve_with_baseline("q", NOT_RERANKED)
        self.assertEqual(baseline, [])
        self.assertEqual([chunk.id for chunk in reranked], ["c1", "c2", "c3"])


class RetrieveStreamEndpointTests(unittest.TestCase):
    def test_streams_msearch_rescored_sources_before_local_rerank_finishes(self):
        class OneStepReverseReranker(_ReverseReranker):
            def rerank_iter(self, question, records, weight, top_k):
                yield ("progress", 1, len(records), 0.5)
                yield ("result", self.rerank(question, records, weight, top_k))

        deps.pipeline.retrievers.get("msearch").snippets = _candidates()
        previous = deps.pipeline.reranker
        deps.pipeline.reranker = OneStepReverseReranker()
        self.addCleanup(setattr, deps.pipeline, "reranker", previous)

        response = TestClient(main.app).post(
            "/retrieve/stream",
            json={
                "question": "q",
                "retrieval": {
                    "retriever": "msearch",
                    "top_k": 3,
                    "options": {"rescore": True},
                    "rerank": {"enabled": True, "weight": 1.0, "candidates": 5},
                },
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        event_names = [
            line.removeprefix("event: ").strip()
            for line in response.text.splitlines()
            if line.startswith("event: ")
        ]
        self.assertEqual(
            event_names,
            ["preliminary_sources", "rerank_progress", "rerank_progress", "sources", "done"],
        )
        self.assertLess(response.text.index('"chunk_id": "c1"'), response.text.index('"chunk_id": "c5"'))


class NoRerankerTests(unittest.TestCase):
    """Without a [reranker] table nothing is reranked, even when a request asks."""

    def test_a_request_for_reranking_runs_without_it(self):
        pipeline = _pipeline(None)

        with self.assertLogs("app.retrieval.pipeline", "INFO") as logs:
            reranked, baseline = pipeline.retrieve_with_baseline("q", RERANKED)

        self.assertEqual([chunk.id for chunk in reranked], ["c1", "c2", "c3"])
        self.assertEqual(baseline, [])
        self.assertIn("no [reranker]", "\n".join(logs.output))
        # Only top_k candidates are asked for, not the reranker's pool.
        self.assertEqual(pipeline.retrievers.get("local").calls[0]["limit"], 3)

    def test_settings_report_no_reranker(self):
        self.assertIsNone(deps.pipeline.reranker)

        reranker = TestClient(main.app).get("/settings").json()["retrieval"]["reranker"]

        self.assertEqual(
            {key: reranker[key] for key in ("enabled", "available", "model", "weight")},
            {"enabled": False, "available": False, "model": "", "weight": 0.0},
        )

    def test_with_a_reranker_it_runs_by_default_at_its_weight(self):
        class Weighted(_ReverseReranker):
            config = RerankerConfig(model="reverse", weight=1.0, candidates=5)

        pipeline = _pipeline(Weighted())

        reranked, baseline = pipeline.retrieve_with_baseline("q", RetrievalParams(retriever="local", top_k=3))

        self.assertEqual(reranked[0].id, "c5")
        self.assertEqual([chunk.id for chunk in baseline], ["c1", "c2", "c3"])
        self.assertEqual(pipeline.retrievers.get("local").calls[0]["limit"], 5)


if __name__ == "__main__":
    unittest.main()
