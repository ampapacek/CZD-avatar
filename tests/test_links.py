from __future__ import annotations

import copy
import unittest
from unittest.mock import patch

from app import instance as app_instance
from app.retrieval.links import public_url, rewrite_chunk_links, rewrite_url
from app.instance import InstanceConfigError, LinkRewrite, parse_instance_config
from app.retrieval.base import RetrievalParams, Snippet
from tests.fake_retriever import FakeRetriever, fake_retrievers

PRIVATE = "https://storage.test/lib/repo-id/file/v1/"
PUBLIC = "https://storage.test/d/token/files/?p=/"
RULE = LinkRewrite(from_prefix=PRIVATE, to_prefix=PUBLIC)

MINIMAL = {
    "retrievers": [
        {"id": "msearch", "type": "msearch", "base_url": "https://m.test", "username_env": "U", "password_env": "P"}
    ],
    "wps": [
        {
            "id": "A",
            "collections": [{"id": "a-docs", "retriever": "msearch", "remote_id": "id-a"}],
            "prompts": [{"id": "a-p", "name": "P", "system_prompt": "S", "user_prompt_template": "{question}"}],
        }
    ]
}


class RewriteUrlTests(unittest.TestCase):
    def test_prefix_is_swapped_and_page_fragment_kept(self) -> None:
        url = PRIVATE + "kdo-tu/Kdo%20tu%20o%208.%20kv%C4%9Btnu_%20V%20%281%29.pdf#page=11"
        self.assertEqual(
            rewrite_url(url, [RULE]),
            PUBLIC + "kdo-tu/Kdo%20tu%20o%208.%20kv%C4%9Btnu_%20V%20%281%29.pdf#page=11",
        )

    def test_path_is_reencoded_for_a_query_value(self) -> None:
        # Raw "&", "+" and spaces would break or change the ?p= value.
        url = PRIVATE + "a b/x&y+z.pdf"
        self.assertEqual(rewrite_url(url, [RULE]), PUBLIC + "a%20b/x%26y%2Bz.pdf")

    def test_no_fragment(self) -> None:
        self.assertEqual(rewrite_url(PRIVATE + "doc.pdf", [RULE]), PUBLIC + "doc.pdf")

    def test_unmatched_and_empty_urls_are_unchanged(self) -> None:
        other = "https://elsewhere.test/lib/repo-id/file/v1/doc.pdf#page=2"
        self.assertEqual(rewrite_url(other, [RULE]), other)
        self.assertEqual(rewrite_url("", [RULE]), "")
        self.assertEqual(rewrite_url(PRIVATE + "doc.pdf", []), PRIVATE + "doc.pdf")

    def test_first_matching_rule_wins(self) -> None:
        second = LinkRewrite(from_prefix=PRIVATE, to_prefix="https://other.test/")
        self.assertEqual(rewrite_url(PRIVATE + "d.pdf", [RULE, second]), PUBLIC + "d.pdf")

    def test_chunk_metadata_urls_are_rewritten_in_place(self) -> None:
        snippets = [
            Snippet(
                id="a",
                text="t",
                metadata={"url": PRIVATE + "d.pdf#page=3", "document_url": PRIVATE + "d.pdf", "source_url": None},
            ),
            Snippet(id="b", text="t", metadata={"url": "https://wiki.test/x"}),
            Snippet(id="c", text="no metadata"),
        ]
        rewrite_chunk_links(snippets, [RULE])
        self.assertEqual(snippets[0].metadata["url"], PUBLIC + "d.pdf#page=3")
        self.assertEqual(snippets[0].metadata["document_url"], PUBLIC + "d.pdf")
        self.assertIsNone(snippets[0].metadata["source_url"])
        self.assertEqual(snippets[1].metadata["url"], "https://wiki.test/x")
        self.assertEqual(snippets[2].metadata, {})

    def test_public_url_uses_the_active_instance(self) -> None:
        instance = parse_instance_config({**MINIMAL, "link_rewrites": [{"from": PRIVATE, "to": PUBLIC}]})
        previous = app_instance.set_instance_config(instance)
        try:
            self.assertEqual(public_url(PRIVATE + "d.pdf"), PUBLIC + "d.pdf")
        finally:
            app_instance.set_instance_config(previous)

    def test_no_instance_means_no_rewrites(self) -> None:
        with patch.object(app_instance, "_instance", None):
            self.assertEqual(public_url(PRIVATE + "d.pdf"), PRIVATE + "d.pdf")


class LinkRewriteConfigTests(unittest.TestCase):
    def test_default_is_no_rewrites(self) -> None:
        self.assertEqual(parse_instance_config(copy.deepcopy(MINIMAL)).link_rewrites, [])

    def test_rules_are_parsed_and_trimmed(self) -> None:
        instance = parse_instance_config({**MINIMAL, "link_rewrites": [{"from": f" {PRIVATE} ", "to": PUBLIC}]})
        self.assertEqual(instance.link_rewrites, [RULE])

    def test_invalid_rules_are_errors(self) -> None:
        for bad in (
            {"from": PRIVATE},
            {"from": "", "to": PUBLIC},
            {"from": PRIVATE, "to": PUBLIC, "extra": 1},
            "not a table",
        ):
            with self.subTest(bad=bad), self.assertRaises(InstanceConfigError):
                parse_instance_config({**MINIMAL, "link_rewrites": [bad]})

    def test_duplicate_from_is_an_error(self) -> None:
        rules = [{"from": PRIVATE, "to": PUBLIC}, {"from": PRIVATE, "to": "https://x.test/"}]
        with self.assertRaises(InstanceConfigError):
            parse_instance_config({**MINIMAL, "link_rewrites": rules})


class PipelineHookTests(unittest.TestCase):
    def setUp(self) -> None:
        instance = parse_instance_config({**MINIMAL, "link_rewrites": [{"from": PRIVATE, "to": PUBLIC}]})
        previous = app_instance.set_instance_config(instance)
        self.addCleanup(app_instance.set_instance_config, previous)
        self.snippet = Snippet(id="a", text="t", score=1.0, citation_id="Z1", metadata={"url": PRIVATE + "d.pdf#page=2"})

    def test_retrieved_snippets_carry_public_links(self) -> None:
        from app.api import deps

        with patch.object(deps.pipeline, "retrievers", fake_retrievers(msearch=FakeRetriever([self.snippet]))):
            candidates = deps.pipeline.retrieve_candidates(
                "q", RetrievalParams(retriever="msearch", top_k=1, rerank_enabled=False)
            )
        self.assertEqual(candidates.candidates[0].metadata["url"], PUBLIC + "d.pdf#page=2")

    def test_retrieve_endpoint_returns_public_links(self) -> None:
        from fastapi.testclient import TestClient

        from app import main

        from app.api import deps

        deps.pipeline.retrievers.get("msearch").snippets = [self.snippet]
        response = TestClient(main.app).post("/retrieve", json={"question": "q", "wp_id": "A", "retrieval": {"top_k": 1}})
        self.assertEqual(response.status_code, 200, response.text)
        (chunk,) = response.json()["retrieved_chunks"]
        self.assertEqual(chunk["metadata"]["url"], PUBLIC + "d.pdf#page=2")


if __name__ == "__main__":
    unittest.main()
