import base64
import copy
import json
import unittest

import httpx

from app.retrieval.base import Snippet
from app.retrieval.msearch import MSearchRetriever, parse_config
from app.chat.prompts import format_context


NO_THRESHOLDS = {"min_score": 0, "min_relative_score": 0}


def _config(**settings):
    return parse_config(
        {"base_url": "https://msearch.example.test", "username_env": "USER_VAR", "password_env": "PASSWORD_VAR", **settings}
    )


def _msearch(documents: list[dict], **settings) -> tuple[MSearchRetriever, list[dict]]:
    """A retriever whose mSearch answers with `documents`, and the search payloads it sent."""

    payloads: list[dict] = []

    def search(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        payloads.append(payload)
        return httpx.Response(200, json={"documents": documents[: payload["max_results"]]})

    retriever = MSearchRetriever(_config(**settings), transport=httpx.MockTransport(search), credentials=("user", "password"))
    return retriever, payloads


def _retrieve(response: dict) -> list[dict]:
    retriever, _ = _msearch(response["documents"])
    return retriever.retrieve("query", collection="c", limit=10, options=NO_THRESHOLDS)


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
        cited, named, plain = (record.metadata for record in records)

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
        chunk = Snippet(
            id="c1",
            citation_id="Z1",
            text="Text.",
            metadata={"title": "Kniha", "source_citation": "Autor, A. (2020). Kniha."},
        )
        self.assertIn("Citace zdroje: Autor, A. (2020). Kniha.", format_context([chunk]))


class MSearchTextTests(unittest.TestCase):
    def test_keyword_hit_uses_full_content_not_highlight_tokens(self) -> None:
        records = _retrieve(KEYWORD_HIT_RESPONSE)

        self.assertEqual(len(records), 1)
        text = records[0].text

        # The chunk must be the real passage, not the highlight token salad.
        self.assertIn("Churchill", text)
        self.assertNotIn("Stalin\n\nStalin", text)

        # Every retrieved chunk should carry real context, not a few keywords.
        self.assertGreater(len(text.split()), 20)

    def test_url_gets_page_fragment_when_page_number_present(self) -> None:
        records = _retrieve(KEYWORD_HIT_RESPONSE)

        self.assertEqual(len(records), 1)
        metadata = records[0].metadata
        self.assertEqual(metadata["page_number"], 108)
        # The page fragment is baked into every URL field so PDF links open at
        # the cited page.
        for key in ("url", "document_url", "source_url"):
            self.assertEqual(metadata[key], "https://storage.ufal.mff.cuni.cz/x.pdf#page=108")

    def test_a_doubled_slash_after_the_host_is_collapsed(self) -> None:
        response = copy.deepcopy(KEYWORD_HIT_RESPONSE)
        response["documents"][0]["document"]["url"] = "https://files.example.test//dir//x.pdf"

        metadata = _retrieve(response)[0].metadata

        # Only the one after the host: the rest of the path is left as stored.
        self.assertEqual(metadata["url"], "https://files.example.test/dir//x.pdf#page=108")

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
        metadata = records[0].metadata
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
            [record.metadata["retrieval_channel"] for record in records],
            ["sem", "key", "sem-key"],
        )
        # The channel scores are unchanged: only "sem"/"key" map onto one.
        self.assertEqual(
            [(record.dense_score, record.bm25_score) for record in records],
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

        self.assertIsNone(records[0].metadata["retrieval_channel"])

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

        self.assertEqual([record.id for record in records], ["msearch:useful-1"])
        self.assertEqual(records[0].citation_id, "Z1")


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

        records = retriever.retrieve("query", collection="c", limit=4, options=NO_THRESHOLDS)

        self.assertEqual([payload["max_results"] for payload in payloads], [4])
        self.assertEqual(len(records), 4)

    def test_retrieve_expands_once_when_first_page_loses_filtered_fragments(self) -> None:
        retriever, payloads = _msearch([_tiny_doc(0), _tiny_doc(1), *(_full_doc(index) for index in range(2, 8))])

        records = retriever.retrieve("query", collection="c", limit=4, options=NO_THRESHOLDS)

        self.assertEqual([payload["max_results"] for payload in payloads], [4, 8])
        self.assertEqual(len(records), 4)
        self.assertEqual([record.id for record in records], ["msearch:doc-2", "msearch:doc-3", "msearch:doc-4", "msearch:doc-5"])

    def test_search_request_carries_the_chosen_options(self) -> None:
        retriever, payloads = _msearch([_full_doc(0)])

        retriever.retrieve(
            "query",
            collection="chosen",
            limit=4,
            options={"mode": "semantic", "min_confidence": 0.4, "rescore": True},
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
        retriever, payloads = _msearch([_full_doc(0)], mode="keyword")

        # An option that is None counts as unset, as the request sends it.
        retriever.retrieve("query", collection="chosen", limit=4, options={"mode": None, "rescore": None})

        self.assertEqual(payloads[0]["collections"], ["chosen"])
        self.assertEqual(payloads[0]["mode"], "keyword")
        # No confidence floor and no rescoring unless asked for.
        self.assertNotIn("min_confidence", payloads[0])
        self.assertNotIn("rescore_method", payloads[0])

    def test_configured_rescoring_and_confidence_apply_unless_overridden(self) -> None:
        retriever, payloads = _msearch([_full_doc(0)], rescore=True, min_confidence=0.3)

        retriever.retrieve("query", collection="c", limit=4, options={})
        retriever.retrieve("query", collection="c", limit=4, options={"rescore": False, "min_confidence": 0.6})

        self.assertEqual((payloads[0]["rescore_method"], payloads[0]["min_confidence"]), ("cross_encoder", 0.3))
        self.assertNotIn("rescore_method", payloads[1])
        self.assertEqual(payloads[1]["min_confidence"], 0.6)

    def test_thresholds_rank_by_score_and_renumber_the_citations(self) -> None:
        # mSearch does not promise score order; index 5 has the best score here.
        documents = [_full_doc(index) for index in (30, 5, 80, 90)]

        def retrieve(**thresholds: float) -> list[dict]:
            retriever, _ = _msearch(documents, min_score=0.6, min_relative_score=0)
            return retriever.retrieve("query", collection="c", limit=4, options=thresholds)

        ranked = retrieve(min_score=0)
        absolute = retrieve(min_score=0.15)
        relative = retrieve(min_score=0, min_relative_score=0.5)
        configured = retrieve()

        self.assertEqual([record.id for record in ranked], [f"msearch:doc-{index}" for index in (5, 30, 80, 90)])
        self.assertEqual([record.citation_id for record in ranked], ["Z1", "Z2", "Z3", "Z4"])
        self.assertEqual([record.id for record in absolute], [f"msearch:doc-{index}" for index in (5, 30, 80)])
        self.assertEqual([record.id for record in relative], ["msearch:doc-5", "msearch:doc-30"])
        self.assertEqual([record.citation_id for record in relative], ["Z1", "Z2"])
        # Without the option, the configured min_score applies.
        self.assertEqual([record.id for record in configured], ["msearch:doc-5", "msearch:doc-30"])

    def test_retrieval_without_credentials_is_refused(self) -> None:
        # The variables the config names are not set.
        retriever = MSearchRetriever(_config(username_env="UNSET_TEST_USER", password_env="UNSET_TEST_PASSWORD"))

        with self.assertRaises(RuntimeError):
            retriever.retrieve("query", collection="c", limit=4, options={})


class CollectionListTests(unittest.TestCase):
    LISTED = [
        {"collection_id": "a", "collection_name": "first-v1", "last_modified": "2026-01-10", "owner": "x"},
        {"collection_id": "", "collection_name": "no-id", "last_modified": "2026-01-01"},
        {"collection_id": "b", "collection_name": "second-v1"},
    ]

    def _retriever(self, ttl: float = 100, password: str = "password") -> tuple[MSearchRetriever, list[httpx.Request]]:
        requests: list[httpx.Request] = []
        self.listed: list[dict] | None = self.LISTED

        def collections(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            if self.listed is None:
                return httpx.Response(503)
            return httpx.Response(200, json={"collections": self.listed})

        retriever = MSearchRetriever(
            _config(collections_cache_ttl_seconds=ttl),
            transport=httpx.MockTransport(collections),
            credentials=("user", password),
        )
        return retriever, requests

    def test_lists_the_collections_that_have_an_id(self) -> None:
        retriever, requests = self._retriever()

        collections = retriever.list_collections()

        self.assertEqual(
            collections,
            [
                {"collection_id": "a", "collection_name": "first-v1", "last_modified": "2026-01-10"},
                {"collection_id": "b", "collection_name": "second-v1", "last_modified": ""},
            ],
        )
        self.assertEqual(requests[0].url.path, "/msearch/collections")

    def test_fresh_list_makes_no_request(self) -> None:
        retriever, requests = self._retriever(ttl=100)

        retriever.list_collections()
        retriever.list_collections()

        self.assertEqual(len(requests), 1)

    def test_forced_refresh_fetches_again(self) -> None:
        retriever, requests = self._retriever(ttl=100)

        retriever.list_collections()
        retriever.list_collections(force_refresh=True)

        self.assertEqual(len(requests), 2)

    def test_ttl_comes_from_settings_and_a_failed_fetch_serves_the_last_good_list(self) -> None:
        # Past the configured TTL the request path fetches again; a failed fetch
        # still serves the last good list.
        retriever, requests = self._retriever(ttl=0.000001)
        first = retriever.list_collections()
        self.listed = None

        second = retriever.list_collections()

        self.assertEqual(len(requests), 2)
        self.assertEqual(second, first)

    def test_without_credentials_nothing_is_listed_or_fetched(self) -> None:
        retriever, requests = self._retriever(password="")

        self.assertEqual(retriever.list_collections(), [])
        self.assertEqual(requests, [])


class ConfigTests(unittest.TestCase):
    REQUIRED = {"base_url": "https://m.test", "username_env": "U", "password_env": "P"}

    def test_defaults_fill_what_the_table_leaves_out(self) -> None:
        config = parse_config(self.REQUIRED)

        self.assertEqual((config.mode, config.min_confidence, config.rescore), ("hybrid", None, False))
        self.assertEqual((config.min_score, config.min_relative_score, config.timeout), (0.2, 0.3, 60.0))

    def test_invalid_tables_are_refused(self) -> None:
        from app.retrieval.config import RetrieverConfigError

        for raw in (
            {"username_env": "U", "password_env": "P"},
            {**self.REQUIRED, "base_url": " "},
            {**self.REQUIRED, "mode": "fuzzy"},
            {**self.REQUIRED, "rescore": "yes"},
            {**self.REQUIRED, "min_score": "0.2"},
            {**self.REQUIRED, "username": "plain-text"},
            {**self.REQUIRED, "timeout": 0},
        ):
            with self.subTest(raw=raw), self.assertRaises(RetrieverConfigError):
                parse_config(raw)

    def test_credentials_come_from_the_variables_the_config_names(self) -> None:
        from unittest.mock import patch

        import app.config

        sent: list[httpx.Request] = []

        def collections(request: httpx.Request) -> httpx.Response:
            sent.append(request)
            return httpx.Response(200, json={"collections": []})

        config = parse_config({**self.REQUIRED, "username_env": "MY_USER", "password_env": "MY_PASS"})
        retriever = MSearchRetriever(config, transport=httpx.MockTransport(collections))
        with patch.object(app.config, "load_env_values", lambda: {"MY_USER": "u"}), patch.dict(
            "os.environ", {"MY_PASS": "p", "MY_USER": "ignored"}
        ):
            retriever.list_collections()

        # .env first, then the process environment.
        self.assertEqual(sent[0].headers["authorization"], "Basic " + base64.b64encode(b"u:p").decode())

if __name__ == "__main__":
    unittest.main()
