import json
import time
import unittest
from unittest.mock import patch

import httpx

from app.config import Settings, get_settings
from app.retrieval import msearch
from app.retrieval.msearch import MSearchRetriever, _group_collections_by_prefix
from app.rag.pipeline import RAGPipeline
from app.rag.prompts import format_context


def _msearch(documents: list[dict], **env: str) -> tuple[MSearchRetriever, list[dict]]:
    """A retriever whose mSearch answers with `documents`, and the search payloads it sent."""

    payloads: list[dict] = []

    def search(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        payloads.append(payload)
        return httpx.Response(200, json={"documents": documents[: payload["max_results"]]})

    settings = Settings(
        MSEARCH_USERNAME="user",
        MSEARCH_PASSWORD="password",
        MSEARCH_BASE_URL="https://msearch.example.test",
        **env,
    )
    return MSearchRetriever(settings, transport=httpx.MockTransport(search)), payloads


def _retrieve(response: dict, top_k: int = 10, **options) -> list[dict]:
    retriever, _ = _msearch(response["documents"])
    return retriever.retrieve("query", top_k, **options)


# Shape mirrors a real mSearch hybrid response: when `highlight: true` is sent,
# BM25 (`source: "key"`) hits come back with a `passages` array whose entries are
# single matched query tokens, not real passage text. The full chunk text always
# lives in `document.content`.
KEYWORD_HIT_RESPONSE = {
    "documents": [
        {
            "document_id": "doc-1",
            "score": 0.81,
            "source": "key",
            "passages": [
                {"text": "Stalin", "section_name": "content"},
                {"text": "Stalin", "section_name": "content"},
                {"text": "Čína", "section_name": "content"},
                {"text": "velmoci", "section_name": "content"},
                {"text": "velmocí", "section_name": "content"},
            ],
            "document": {
                "id": "v2026-02/soudobe-dejiny-cele/1997-01.pdf_page_108",
                "title": "1997-01.pdf",
                "file_name": "1997-01.pdf",
                "url": "https://storage.ufal.mff.cuni.cz/x.pdf",
                "page_number": 108,
                "content": (
                    "106 Soudobé dějiny IV/1 nemá nic společného. Avšak Stalin, jak "
                    "Churchill později potvrdil, pevně a věrně dodržel naši dohodu z "
                    "října a během dlouhých měsíců bojů o vliv ve střední Evropě se "
                    "Čína teprve postupně stávala skutečnou velmocí na světové scéně."
                ),
            },
        }
    ]
}


# Shapes from live `wp1-histoedu-v2026-02` hits (2026-10-18): `Název` is the
# collection name, `Citace` a full citation that is often empty. Older collections
# carry neither field, and `title` is just the file name.
NAMED_COLLECTION_RESPONSE = {
    "documents": [
        {
            "document_id": "doc-cited",
            "score": 0.9,
            "source": "sem",
            "document": {
                "id": "lib:/v2026-02/svazek-stb-jako-historicky-pramen/tomek.pdf_page_3",
                "title": "tomek.pdf",
                "file_name": "tomek.pdf",
                "page_number": 3,
                "Název": "Svazek StB Jako Historický Pramen",
                "Citace": "Tomek, P. (2005). Svazek StB jako historicky pramen. Soudobe Dejiny, 12(1), 208–214.",
                "content": "Svazky StB jsou historickým pramenem, který vyžaduje kritický přístup badatele.",
            },
        },
        {
            "document_id": "doc-named",
            "score": 0.8,
            "source": "key",
            "document": {
                "id": "lib:/v2026-02/soudobe-dejiny-cele/2015-03.pdf_page_232",
                "title": "2015-03.pdf",
                "file_name": "2015-03.pdf",
                "page_number": 232,
                "Citace": "",
                "Název": "Archiv časopisu Soudobé dějiny",
                "content": "Soudobé dějiny přinášejí studie o normalizaci a jejích společenských dopadech.",
            },
        },
        {
            "document_id": "doc-plain",
            "score": 0.7,
            "source": "sem",
            "document": {
                "id": "lib:/zdroje/73/rozdeleni_minulosti.pdf_page_90",
                "title": "rozdeleni_minulosti.pdf",
                "file_name": "rozdeleni_minulosti.pdf",
                "page_number": 90,
                "content": "Rozděleni minulostí popisuje vytváření politických identit po roce 1989.",
            },
        },
    ]
}


class MSearchCollectionNameTests(unittest.TestCase):
    def test_collection_name_becomes_title_and_citation_is_carried(self) -> None:
        records = _retrieve(NAMED_COLLECTION_RESPONSE)
        cited, named, plain = (record["metadata"] for record in records)

        self.assertEqual(cited["title"], "Svazek StB Jako Historický Pramen")
        self.assertTrue(cited["source_citation"].startswith("Tomek, P. (2005)."))

        self.assertEqual(named["title"], "Archiv časopisu Soudobé dějiny")
        self.assertIsNone(named["source_citation"])

        self.assertEqual(plain["title"], "rozdeleni_minulosti.pdf")
        self.assertIsNone(plain["source_citation"])

    def test_msearch_citation_is_kept_out_of_the_prompt(self) -> None:
        records = _retrieve(NAMED_COLLECTION_RESPONSE)
        context = format_context(records)

        self.assertIn("Svazek StB Jako Historický Pramen", context)
        self.assertNotIn("Citace zdroje", context)
        self.assertNotIn("Tomek, P. (2005)", context)

    def test_local_citation_still_reaches_the_prompt(self) -> None:
        chunk = {
            "citation_id": "Z1",
            "text": "Text.",
            "metadata": {"title": "Kniha", "source_citation": "Autor, A. (2020). Kniha."},
        }
        self.assertIn("Citace zdroje: Autor, A. (2020). Kniha.", format_context([chunk]))


class MSearchTextTests(unittest.TestCase):
    def test_keyword_hit_uses_full_content_not_highlight_tokens(self) -> None:
        records = _retrieve(KEYWORD_HIT_RESPONSE)

        self.assertEqual(len(records), 1)
        text = records[0]["text"]

        # The chunk must be the real passage, not the highlight token salad.
        self.assertIn("Churchill", text)
        self.assertNotIn("Stalin\n\nStalin", text)

        # Every retrieved chunk should carry real context, not a few keywords.
        self.assertGreater(len(text.split()), 20)

    def test_url_gets_page_fragment_when_page_number_present(self) -> None:
        records = _retrieve(KEYWORD_HIT_RESPONSE)

        self.assertEqual(len(records), 1)
        metadata = records[0]["metadata"]
        self.assertEqual(metadata["page_number"], 108)
        # The page fragment is baked into every URL field so PDF links open at
        # the cited page.
        for key in ("url", "document_url", "source_url"):
            self.assertEqual(metadata[key], "https://storage.ufal.mff.cuni.cz/x.pdf#page=108")

    def test_url_has_no_fragment_when_page_number_missing(self) -> None:
        response = {
            "documents": [
                {
                    "document_id": "doc-2",
                    "score": 0.5,
                    "source": "sem",
                    "document": {
                        "id": "some-doc.pdf",
                        "title": "some-doc.pdf",
                        "url": "https://storage.ufal.mff.cuni.cz/some-doc.pdf",
                        "content": (
                            "This is a full passage of real text with more than a "
                            "handful of unique words so it survives the fallback filter."
                        ),
                    },
                }
            ]
        }
        records = _retrieve(response)

        self.assertEqual(len(records), 1)
        metadata = records[0]["metadata"]
        self.assertIsNone(metadata["page_number"])
        self.assertEqual(metadata["url"], "https://storage.ufal.mff.cuni.cz/some-doc.pdf")

    def test_retrieval_channel_is_recorded_for_every_hit(self) -> None:
        # mSearch returns a single score per hit, so a hybrid "sem-key" hit sets
        # neither channel score; the raw channel in metadata is what lets the UI
        # name it instead of showing a bare score.
        response = {
            "documents": [
                {
                    "document_id": f"doc-{channel}",
                    "score": 0.53,
                    "source": channel,
                    "document": {
                        "id": f"doc-{channel}",
                        "title": f"{channel}.pdf",
                        "content": (
                            "This is a full passage of real text with more than a "
                            "handful of unique words so it survives the fallback filter."
                        ),
                    },
                }
                for channel in ("sem", "key", "sem-key")
            ]
        }

        records = _retrieve(response)

        self.assertEqual(
            [record["metadata"]["retrieval_channel"] for record in records],
            ["sem", "key", "sem-key"],
        )
        # The channel scores are unchanged: only "sem"/"key" map onto one.
        self.assertEqual(
            [(record["dense_score"], record["bm25_score"]) for record in records],
            [(0.53, None), (None, 0.53), (None, None)],
        )

    def test_retrieval_channel_is_none_when_absent(self) -> None:
        response = {
            "documents": [
                {
                    "document_id": "doc-nochannel",
                    "score": 0.4,
                    "document": {
                        "id": "doc-nochannel",
                        "title": "nochannel.pdf",
                        "content": (
                            "This is a full passage of real text with more than a "
                            "handful of unique words so it survives the fallback filter."
                        ),
                    },
                }
            ]
        }

        records = _retrieve(response)

        self.assertIsNone(records[0]["metadata"]["retrieval_channel"])

    def test_passage_only_keyword_fragments_are_omitted(self) -> None:
        response = {
            "documents": [
                {
                    "document_id": "tiny-1",
                    "score": 0.9,
                    "source": "key",
                    "passages": [
                        {"text": "Josefa Toufara"},
                        {"text": "Josef-Toufar"},
                        {"text": "Toufar a"},
                    ],
                    "document": {"id": "tiny-1", "title": "tiny.pdf", "content": ""},
                },
                {
                    "document_id": "tiny-2",
                    "score": 0.8,
                    "source": "key",
                    "passages": [
                        {"text": "Josef Toufar Josef Toufar Josef Toufar Josef Toufar Josef Toufar Josef Toufar"},
                    ],
                    "document": {"id": "tiny-2", "title": "repeated.pdf", "content": ""},
                },
                {
                    "document_id": "useful-1",
                    "score": 0.7,
                    "source": "key",
                    "passages": [
                        {
                            "text": (
                                "Během vyšetřování Josefa Toufara v únoru 1950 vznikla "
                                "propaganda kolem událostí v Číhošti."
                            )
                        },
                    ],
                    "document": {"id": "useful-1", "title": "useful.pdf", "content": ""},
                },
            ],
        }

        records = _retrieve(response)

        self.assertEqual([record["chunk_id"] for record in records], ["msearch:useful-1"])
        self.assertEqual(records[0]["citation_id"], "Z1")


class CollectionGroupingTests(unittest.TestCase):
    def test_groups_all_versions_per_wp_newest_first(self) -> None:
        collections = [
            {"collection_id": "a", "collection_name": "wp1-histoedu-v2026-01", "last_modified": "2026-01-10"},
            {"collection_id": "b", "collection_name": "wp1-histoedu-v2026-02", "last_modified": "2026-02-10"},
            {"collection_id": "c", "collection_name": "wp3-law-v2026-02", "last_modified": "2026-02-01"},
            {"collection_id": "d", "collection_name": "public-misc", "last_modified": "2026-03-01"},
            {"collection_id": "", "collection_name": "wp2-zaplavy-v1", "last_modified": "2026-01-01"},
        ]

        grouped = _group_collections_by_prefix(collections, {"wp1", "wp2", "wp3", "public-x"})

        # All wp1 versions kept, newest first; entries outside the configured
        # prefixes and id-less entries dropped.
        self.assertEqual([entry["collection_id"] for entry in grouped["wp1"]], ["b", "a"])
        self.assertEqual([entry["collection_id"] for entry in grouped["wp3"]], ["c"])
        self.assertNotIn("wp2", grouped)
        self.assertNotIn("public", grouped)

    def test_groups_only_the_configured_prefixes(self) -> None:
        collections = [
            {"collection_id": "a", "collection_name": "WP1-histoedu-v1", "last_modified": "2026-01-10"},
            {"collection_id": "b", "collection_name": "kurz-dejepis-v1", "last_modified": "2026-02-10"},
        ]

        grouped = _group_collections_by_prefix(collections, {"kurz"})

        self.assertEqual(grouped, {"kurz": [{"collection_id": "b", "collection_name": "kurz-dejepis-v1", "last_modified": "2026-02-10"}]})


def _full_doc(index: int) -> dict:
    return {
        "document_id": f"doc-{index}",
        "score": 1.0 - (index / 100),
        "source": "sem",
        "document": {
            "id": f"doc-{index}",
            "title": f"doc-{index}.pdf",
            "content": f"Full chunk text for document {index} with enough context.",
        },
    }


def _tiny_doc(index: int) -> dict:
    return {
        "document_id": f"tiny-{index}",
        "score": 1.0 - (index / 100),
        "source": "key",
        "passages": [{"text": "Josefa Toufara"}],
        "document": {"id": f"tiny-{index}", "title": f"tiny-{index}.pdf", "content": ""},
    }


class MSearchRetrieveTests(unittest.TestCase):
    def test_retrieve_asks_for_top_k_when_first_page_is_usable(self) -> None:
        retriever, payloads = _msearch([_full_doc(index) for index in range(8)])

        records = retriever.retrieve("query", top_k=4)

        self.assertEqual([payload["max_results"] for payload in payloads], [4])
        self.assertEqual(len(records), 4)

    def test_retrieve_expands_once_when_first_page_loses_filtered_fragments(self) -> None:
        retriever, payloads = _msearch([_tiny_doc(0), _tiny_doc(1), *(_full_doc(index) for index in range(2, 8))])

        records = retriever.retrieve("query", top_k=4)

        self.assertEqual([payload["max_results"] for payload in payloads], [4, 8])
        self.assertEqual(len(records), 4)
        self.assertEqual([record["chunk_id"] for record in records], ["msearch:doc-2", "msearch:doc-3", "msearch:doc-4", "msearch:doc-5"])

    def test_search_request_carries_the_chosen_options(self) -> None:
        retriever, payloads = _msearch([_full_doc(0)])

        retriever.retrieve(
            "query", top_k=4, collection_id="chosen", mode="semantic", min_confidence=0.4, rescore_method="cross_encoder"
        )

        self.assertEqual(
            payloads[0],
            {
                "collections": ["chosen"],
                "query": "query",
                "max_results": 4,
                "mode": "semantic",
                "include_content": ["full"],
                "result_format": "flat",
                "highlight": True,
                "min_confidence": 0.4,
                "rescore_method": "cross_encoder",
            },
        )

    def test_unset_options_fall_back_to_the_configured_defaults(self) -> None:
        retriever, payloads = _msearch([_full_doc(0)], MSEARCH_COLLECTION="configured", MSEARCH_MODE="keyword")

        retriever.retrieve("query", top_k=4)

        self.assertEqual(payloads[0]["collections"], ["configured"])
        self.assertEqual(payloads[0]["mode"], "keyword")
        # No confidence floor and no rescoring unless asked for.
        self.assertNotIn("min_confidence", payloads[0])
        self.assertNotIn("rescore_method", payloads[0])

    def test_thresholds_rank_by_score_and_renumber_the_citations(self) -> None:
        # mSearch does not promise score order; index 5 has the best score here.
        documents = [_full_doc(index) for index in (30, 5, 80, 90)]

        ranked = _msearch(documents)[0].retrieve("query", top_k=4)
        absolute = _msearch(documents)[0].retrieve("query", top_k=4, min_score=0.15)
        relative = _msearch(documents)[0].retrieve("query", top_k=4, min_relative_score=0.5)

        self.assertEqual([record["chunk_id"] for record in ranked], [f"msearch:doc-{index}" for index in (5, 30, 80, 90)])
        self.assertEqual([record["citation_id"] for record in ranked], ["Z1", "Z2", "Z3", "Z4"])
        self.assertEqual([record["chunk_id"] for record in absolute], [f"msearch:doc-{index}" for index in (5, 30, 80)])
        self.assertEqual([record["chunk_id"] for record in relative], ["msearch:doc-5", "msearch:doc-30"])
        self.assertEqual([record["citation_id"] for record in relative], ["Z1", "Z2"])

    def test_retrieval_without_credentials_is_refused(self) -> None:
        retriever = MSearchRetriever(Settings(MSEARCH_USERNAME="", MSEARCH_PASSWORD=""))

        with self.assertRaises(RuntimeError):
            retriever.retrieve("query", top_k=4)


class _RecordingMSearchRetriever:
    """Captures the kwargs the pipeline passes to mSearch retrieval."""

    def __init__(self):
        self.calls = []

    def retrieve(self, question, top_k, **kwargs):
        self.calls.append(kwargs)
        return []


class MSearchRescoreWiringTests(unittest.TestCase):
    def _pipeline(self):
        pipeline = RAGPipeline(get_settings())
        recorder = _RecordingMSearchRetriever()
        pipeline._msearch_retriever = recorder
        return pipeline, recorder

    def test_rescore_enabled_passes_cross_encoder(self):
        pipeline, recorder = self._pipeline()
        pipeline.retrieve_candidates("q", top_k=5, retrieval_backend="msearch", msearch_rescore=True)
        self.assertEqual(recorder.calls[0]["rescore_method"], "cross_encoder")

    def test_rescore_disabled_passes_none(self):
        pipeline, recorder = self._pipeline()
        pipeline.retrieve_candidates("q", top_k=5, retrieval_backend="msearch", msearch_rescore=False)
        self.assertIsNone(recorder.calls[0]["rescore_method"])

    def test_rescore_default_follows_settings(self):
        pipeline, recorder = self._pipeline()
        # msearch_rescore=None means "use the configured default" (False by default).
        pipeline.retrieve_candidates("q", top_k=5, retrieval_backend="msearch")
        expected = "cross_encoder" if pipeline.settings.msearch_rescore else None
        self.assertEqual(recorder.calls[0]["rescore_method"], expected)


class CollectionsCacheTtlTests(unittest.TestCase):
    def _retriever(self, ttl: str) -> MSearchRetriever:
        return MSearchRetriever(
            Settings(
                MSEARCH_USERNAME="user",
                MSEARCH_PASSWORD="password",
                MSEARCH_BASE_URL="https://msearch.example.test",
                MSEARCH_COLLECTIONS_CACHE_TTL_SECONDS=ttl,
            )
        )

    def _seed(self, retriever: MSearchRetriever, age_seconds: float) -> None:
        msearch._collections_cache[retriever.base_url] = msearch._CollectionsCacheEntry(
            collections=[{"collection_id": "wp1-cached"}],
            fetched_at=time.time() - age_seconds,
        )

    def tearDown(self) -> None:
        msearch.clear_collections_cache()

    def test_fresh_cache_makes_no_request(self) -> None:
        retriever = self._retriever("100")
        self._seed(retriever, age_seconds=50)
        with patch.object(msearch.httpx, "Client", side_effect=AssertionError("no fetch expected")):
            collections = retriever._fetch_collections()

        self.assertEqual(collections, [{"collection_id": "wp1-cached"}])

    def test_ttl_comes_from_settings(self) -> None:
        # Past the configured TTL the request path fetches again; a failed fetch
        # still serves the last good list.
        retriever = self._retriever("100")
        self._seed(retriever, age_seconds=150)
        with patch.object(msearch.httpx, "Client", side_effect=RuntimeError("down")) as client:
            collections = retriever._fetch_collections()

        client.assert_called_once()
        self.assertEqual(collections, [{"collection_id": "wp1-cached"}])


if __name__ == "__main__":
    unittest.main()
