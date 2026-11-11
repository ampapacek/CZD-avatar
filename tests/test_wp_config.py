from __future__ import annotations

import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.chat.prompts import OptionDef, PlaceholderDef
from app.instance import (
    InstanceConfigError,
    default_wp_id,
    get_wp_config,
    group_collections_by_prefix,
    is_valid_wp_id,
    load_instance_config,
    load_wp_configs,
    parse_instance_config,
    resolve_wp_id,
    restricted_collection_prefixes,
    restricted_remote_collection_ids,
    wp_allowed_providers,
    wp_collection_prefixes,
    wp_public_payload,
)

REPO_ROOT = Path(__file__).resolve().parents[1]

MSEARCH = {"id": "m", "type": "msearch", "base_url": "https://m.test", "username_env": "U", "password_env": "P"}
LOCAL = {"id": "l", "type": "local", "qdrant_path": "q", "qdrant_collection": "c", "catalog_path": "c.jsonl", "embedding_model": "e"}
RETRIEVERS = [MSEARCH]
TOML_RETRIEVER = "[[retrievers]]\nid = 'm'\ntype = 'msearch'\nbase_url = 'https://m.test'\nusername_env = 'U'\npassword_env = 'P'\n"

MINIMAL = {
    "retrievers": RETRIEVERS,
    "wps": [
        {
            "id": "A",
            "collections": [{"id": "a-docs", "retriever": "m", "remote_id": "id-a"}],
            "prompts": [{"id": "a-p", "name": "P", "system_prompt": "S", "user_prompt_template": "{question}"}],
        }
    ]
}


def _minimal(**wp_fields: object) -> dict:
    data = copy.deepcopy(MINIMAL)
    data["wps"][0].update(wp_fields)
    return data


class ActiveInstanceTests(unittest.TestCase):
    """The test fixture (tests/fixtures/instance.toml) is the active instance."""

    def test_loads_the_fixture_wps_in_order(self) -> None:
        self.assertEqual([wp.id for wp in load_wp_configs()], ["WP1-historie", "WP2-média", "WP3-právo"])

    def test_default_wp_is_first(self) -> None:
        self.assertEqual(default_wp_id(), "WP1-historie")

    def test_resolve_wp_id_falls_back_to_default(self) -> None:
        self.assertEqual(resolve_wp_id("WP3-právo"), "WP3-právo")
        self.assertEqual(resolve_wp_id("does-not-exist"), default_wp_id())
        self.assertEqual(resolve_wp_id(None), default_wp_id())
        self.assertEqual(resolve_wp_id("  "), default_wp_id())

    def test_is_valid_wp_id(self) -> None:
        self.assertTrue(is_valid_wp_id("WP2-média"))
        self.assertFalse(is_valid_wp_id("WP9-nope"))

    def test_provider_restriction_comes_from_the_file(self) -> None:
        self.assertEqual(wp_allowed_providers("WP2-média"), ["test"])
        self.assertIsNone(wp_allowed_providers("WP1-historie"))
        self.assertIsNone(wp_allowed_providers("unknown"))
        self.assertEqual(restricted_collection_prefixes(), {"wp2": ["test"]})
        self.assertEqual(restricted_remote_collection_ids(), {"00000000-0000-4000-8000-000000000002": ["test"]})
        self.assertEqual(wp_collection_prefixes(), {"wp1", "wp2", "wp3"})

    def test_public_payload_shape(self) -> None:
        payload = wp_public_payload()
        self.assertEqual(len(payload), 3)
        self.assertEqual(
            set(payload[0]),
            {
                "id",
                "label",
                "description",
                "builtin_prompts",
                "default_prompt_id",
                "collections",
                "default_collection_id",
                "collection_prefix",
                "questions",
                "placeholders",
                "allowed_providers",
            },
        )
        self.assertEqual(
            set(payload[0]["builtin_prompts"][0]),
            {"id", "name", "system_prompt", "user_prompt_template", "placeholders"},
        )
        self.assertEqual(payload[1]["allowed_providers"], ["test"])
        self.assertIsNone(payload[0]["allowed_providers"])

    def test_prompt_text_is_kept_verbatim(self) -> None:
        wp1 = get_wp_config("WP1-historie")
        assert wp1 is not None
        ucitel = next(prompt for prompt in wp1.builtin_prompts if prompt.id == "wp1-ucitel")
        self.assertEqual(ucitel.system_prompt, "Jsi testovací učitel. Cituj zdroje jako [^Z1].\n\nDélka: {length}")


class CollectionGroupingTests(unittest.TestCase):
    def test_groups_all_versions_per_wp_newest_first(self) -> None:
        collections = [
            {"collection_id": "a", "collection_name": "wp1-histoedu-v2026-01", "last_modified": "2026-01-10"},
            {"collection_id": "b", "collection_name": "wp1-histoedu-v2026-02", "last_modified": "2026-02-10"},
            {"collection_id": "c", "collection_name": "wp3-law-v2026-02", "last_modified": "2026-02-01"},
            {"collection_id": "d", "collection_name": "public-misc", "last_modified": "2026-03-01"},
        ]

        grouped = group_collections_by_prefix(collections, {"wp1", "wp2", "wp3", "public-x"})

        # All wp1 versions kept, newest first; entries outside the configured
        # prefixes dropped.
        self.assertEqual([entry["collection_id"] for entry in grouped["wp1"]], ["b", "a"])
        self.assertEqual([entry["collection_id"] for entry in grouped["wp3"]], ["c"])
        self.assertNotIn("wp2", grouped)
        self.assertNotIn("public", grouped)

    def test_groups_only_the_configured_prefixes(self) -> None:
        collections = [
            {"collection_id": "a", "collection_name": "WP1-histoedu-v1", "last_modified": "2026-01-10"},
            {"collection_id": "b", "collection_name": "kurz-dejepis-v1", "last_modified": "2026-02-10"},
        ]

        grouped = group_collections_by_prefix(collections, {"kurz"})

        self.assertEqual(grouped, {"kurz": [{"collection_id": "b", "collection_name": "kurz-dejepis-v1", "last_modified": "2026-02-10"}]})


class ExampleFileTests(unittest.TestCase):
    def test_the_tracked_example_file_is_valid(self) -> None:
        instance = load_instance_config(REPO_ROOT / "instance.example.toml")
        self.assertTrue(instance.wps)


class LoaderTests(unittest.TestCase):
    def _write(self, text: str) -> Path:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "instance.toml"
        path.write_text(text, encoding="utf-8")
        return path

    def test_no_path_explains_what_to_set(self) -> None:
        for value in (None, "", "."):
            with self.subTest(value=value), self.assertRaises(InstanceConfigError) as raised:
                load_instance_config(value)
            self.assertIn("INSTANCE_CONFIG_PATH", str(raised.exception))
            self.assertIn("instance.example.toml", str(raised.exception))

    def test_missing_file_is_an_error(self) -> None:
        with self.assertRaises(InstanceConfigError) as raised:
            load_instance_config("/does/not/exist.toml")
        self.assertIn("was not found", str(raised.exception))

    def test_invalid_toml_is_an_error(self) -> None:
        with self.assertRaises(InstanceConfigError) as raised:
            load_instance_config(self._write("[[wps]\nid = "))
        self.assertIn("could not be read", str(raised.exception))

    def test_literal_strings_keep_the_text_verbatim(self) -> None:
        path = self._write(
            TOML_RETRIEVER + "[[wps]]\nid = 'A'\n"
            "[[wps.collections]]\nid = 'c'\nretriever = 'm'\nremote_id = 'r'\n"
            "[[wps.prompts]]\nid = 'p'\nname = 'P'\n"
            "system_prompt = '''\nŘádek \\n bez escape.  \n\n  Odsazení {length} '''\n"
            "user_prompt_template = '''\n{question}'''\n"
        )
        prompt = load_instance_config(path).wps[0].builtin_prompts[0]
        self.assertEqual(prompt.system_prompt, "Řádek \\n bez escape.  \n\n  Odsazení {length} ")
        self.assertEqual(prompt.user_prompt_template, "{question}")

    def test_minimal_file_gets_defaults(self) -> None:
        instance = parse_instance_config(_minimal())
        wp = instance.wps[0]
        self.assertTrue(instance.shared_presets)
        self.assertEqual(wp.label, "A")
        self.assertEqual(wp.default_prompt_id, "a-p")
        self.assertEqual(wp.default_collection_id, "a-docs")
        self.assertEqual(wp.questions, [])
        self.assertEqual(wp.collection_prefix, "")
        self.assertIsNone(wp.allowed_providers)
        self.assertEqual(instance.retrieval.top_k, 10)
        self.assertIsNone(instance.reranker)

    def test_values_are_normalized(self) -> None:
        data = _minimal(
            collection_prefix=" Kurz ",
            allowed_providers=[" AIUfal "],
            questions=["  Jedna?  ", "", "   "],
        )
        wp = parse_instance_config({**data, "providers": [{"id": "aiufal", "base_url": "https://llm.test"}]}).wps[0]
        self.assertEqual(wp.collection_prefix, "kurz")
        self.assertEqual(wp.allowed_providers, ["aiufal"])
        self.assertEqual(wp.questions, ["Jedna?"])

    def test_shared_presets_switch(self) -> None:
        self.assertFalse(parse_instance_config({**_minimal(), "shared_presets": False}).shared_presets)

    def test_placeholders_are_parsed(self) -> None:
        prompt = {
            "id": "a-p",
            "name": "P",
            "system_prompt": "{tone}",
            "user_prompt_template": "{question}",
            "placeholders": {
                "tone": {
                    "label": "Tón",
                    "kind": "select",
                    "default": "calm",
                    "options": [{"name": "calm", "label": "Klidný", "text": "Piš klidně."}],
                }
            },
        }
        parsed = parse_instance_config(_minimal(prompts=[prompt])).wps[0].builtin_prompts[0]
        self.assertEqual(
            parsed.placeholders,
            {
                "tone": PlaceholderDef(
                    label="Tón",
                    kind="select",
                    default="calm",
                    options=[OptionDef(name="calm", label="Klidný", text="Piš klidně.")],
                )
            },
        )

    def test_invalid_files_are_rejected(self) -> None:
        second = copy.deepcopy(MINIMAL["wps"][0])
        second["prompts"][0]["id"] = "b-p"
        same_prompt = copy.deepcopy(MINIMAL["wps"][0])
        same_prompt["id"] = "B"
        cases = {
            "no wps": ({"retrievers": RETRIEVERS}, "at least one [[wps]]"),
            "unknown top key": ({**_minimal(), "wp": []}, "unknown key(s) wp"),
            "unknown wp key": (_minimal(requires_aiufal=True), "unknown key(s) requires_aiufal"),
            "duplicate wp": ({"retrievers": RETRIEVERS, "wps": [MINIMAL["wps"][0], second]}, "duplicate WP id 'A'"),
            "duplicate prompt": (
                {"retrievers": RETRIEVERS, "wps": [MINIMAL["wps"][0], same_prompt]},
                "duplicate prompt id 'a-p'",
            ),
            "no prompts": (_minimal(prompts=[]), "at least one [[wps.prompts]]"),
            "no collections": (_minimal(collections=[]), "at least one [[wps.collections]]"),
            "default prompt": (_minimal(default_prompt="nope"), "default_prompt 'nope'"),
            "default collection": (_minimal(default_collection="nope"), "default_collection 'nope'"),
            "empty providers": (_minimal(allowed_providers=[]), "allowed_providers"),
            "provider not a string": (_minimal(allowed_providers=[1]), "allowed_providers"),
            "prefix with dash": (_minimal(collection_prefix="wp-1"), "collection_prefix"),
            "questions not strings": (_minimal(questions="Jedna?"), "questions"),
            "shared_presets not bool": ({**_minimal(), "shared_presets": "no"}, "shared_presets"),
            "empty system prompt": (
                _minimal(prompts=[{"id": "a-p", "name": "P", "system_prompt": "  ", "user_prompt_template": "{question}"}]),
                "system_prompt",
            ),
            "bad placeholder kind": (
                _minimal(
                    placeholders={"tone": {"kind": "radio"}},
                ),
                "kind must be",
            ),
            "unknown allowed provider": (
                _minimal(allowed_providers=["nope"]),
                "WP A allowed_providers names provider(s) nope that no [[providers]] table defines",
            ),
            "unknown default provider": (
                {**_minimal(), "default_provider": "nope"},
                "default_provider 'nope'",
            ),
            "invalid provider": ({**_minimal(), "providers": [{"id": "p"}]}, "provider p needs a non-empty 'base_url'"),
            "app_title not a string": ({**_minimal(), "app_title": 1}, "app_title"),
        }
        for name, (data, message) in cases.items():
            with self.subTest(name), self.assertRaises(InstanceConfigError) as raised:
                parse_instance_config(data)
            self.assertIn(message, str(raised.exception))

    def test_providers_default_provider_and_title(self) -> None:
        providers = [{"id": "a", "base_url": "https://a.test"}, {"id": "b", "base_url": "https://b.test"}]
        instance = parse_instance_config(
            {**_minimal(), "app_title": " Demo ", "default_provider": "b", "providers": providers}
        )
        self.assertEqual(instance.app_title, "Demo")
        self.assertEqual(instance.default_provider, "b")
        self.assertEqual([provider.id for provider in instance.providers], ["a", "b"])
        self.assertEqual(instance.provider("b").base_url, "https://b.test")
        self.assertIsNone(instance.provider("c"))

        bare = parse_instance_config(_minimal())
        self.assertEqual(bare.app_title, "CZD-Avatar")
        self.assertEqual(bare.default_provider, "")
        self.assertEqual(bare.providers, ())

    def test_two_restricted_wps_keep_their_own_providers(self) -> None:
        second = copy.deepcopy(MINIMAL["wps"][0])
        second.update(id="B", collection_prefix="b", allowed_providers=["other"])
        second["prompts"][0]["id"] = "b-p"
        second["collections"][0]["remote_id"] = "id-b"
        instance = parse_instance_config(
            {
                "providers": [{"id": "one", "base_url": "https://one.test"}, {"id": "other", "base_url": "https://other.test"}],
                "retrievers": RETRIEVERS,
                "wps": [{**MINIMAL["wps"][0], "collection_prefix": "a", "allowed_providers": ["one"]}, second],
            }
        )
        with patch("app.instance._instance", instance):
            self.assertEqual(restricted_collection_prefixes(), {"a": ["one"], "b": ["other"]})
            self.assertEqual(restricted_remote_collection_ids(), {"id-a": ["one"], "id-b": ["other"]})


class RetrieverConfigTests(unittest.TestCase):
    """[[retrievers]], [retrieval], [reranker] and the collections that use them."""

    def _collection(self, **fields: object) -> dict:
        return _minimal(collections=[{"id": "a-docs", **fields}])

    def test_retrievers_keep_their_id_type_and_parsed_settings(self) -> None:
        instance = parse_instance_config({**_minimal(), "retrievers": [MSEARCH, LOCAL]})

        self.assertEqual([(entry.id, entry.type) for entry in instance.retrievers], [("m", "msearch"), ("l", "local")])
        self.assertEqual(instance.retriever("m").config.base_url, "https://m.test")
        self.assertEqual(instance.retriever("l").config.embedding_model, "e")
        self.assertIsNone(instance.retriever("x"))

    def test_collections_point_at_a_retriever(self) -> None:
        data = _minimal(collections=[{"id": "a-docs", "retriever": "m", "remote_id": "id-a"}, {"id": "a-local", "retriever": "l"}])
        wp = parse_instance_config({**data, "retrievers": [MSEARCH, LOCAL]}).wps[0]

        self.assertEqual(
            [(item.id, item.label, item.retriever, item.remote_id) for item in wp.collections],
            [("a-docs", "a-docs", "m", "id-a"), ("a-local", "a-local", "l", "")],
        )

    def test_retrieval_defaults_and_the_reranker(self) -> None:
        instance = parse_instance_config(
            {**_minimal(), "retrieval": {"top_k": 4}, "reranker": {"model": "some/reranker", "weight": 0.5}}
        )

        self.assertEqual(instance.retrieval.top_k, 4)
        self.assertEqual(
            (instance.reranker.model, instance.reranker.weight, instance.reranker.candidates, instance.reranker.device),
            ("some/reranker", 0.5, 40, ""),
        )

    def test_invalid_retrieval_config_is_rejected(self) -> None:
        cases = {
            "no retrievers": ({"wps": MINIMAL["wps"]}, "at least one [[retrievers]]"),
            "duplicate retriever": ({**_minimal(), "retrievers": [MSEARCH, MSEARCH]}, "duplicate retriever id 'm'"),
            "unknown type": ({**_minimal(), "retrievers": [{**MSEARCH, "type": "elastic"}]}, "unknown type 'elastic'"),
            "unknown key in a retriever": (
                {**_minimal(), "retrievers": [{**MSEARCH, "max_results": 5}]},
                "retriever m: unknown key(s) max_results",
            ),
            "missing setting": ({**_minimal(), "retrievers": [{"id": "m", "type": "msearch"}]}, "retriever m: needs"),
            "no type": ({**_minimal(), "retrievers": [{"id": "m"}]}, "needs a non-empty 'type'"),
            "unknown retriever in a collection": (self._collection(retriever="other", remote_id="x"), "'other'"),
            "collection without retriever": (self._collection(remote_id="x"), "needs a non-empty 'retriever'"),
            "missing remote_id": (self._collection(retriever="m"), "needs a non-empty 'remote_id'"),
            "remote_id on one corpus": (
                {**self._collection(retriever="l", remote_id="x"), "retrievers": [MSEARCH, LOCAL]},
                "takes no remote_id",
            ),
            "old collection key": (self._collection(msearch_collection_id="x"), "unknown key(s) msearch_collection_id"),
            "old wp flag": (_minimal(local_retrieval=True), "unknown key(s) local_retrieval"),
            "unknown retrieval key": ({**_minimal(), "retrieval": {"top": 3}}, "[retrieval]: unknown key(s) top"),
            "negative top_k": ({**_minimal(), "retrieval": {"top_k": -1}}, "top_k"),
            "reranker without model": ({**_minimal(), "reranker": {"weight": 0.5}}, "[reranker]: needs 'model'"),
            "reranker enabled key": (
                {**_minimal(), "reranker": {"model": "r", "enabled": True}},
                "[reranker]: unknown key(s) enabled",
            ),
            "reranker weight": ({**_minimal(), "reranker": {"model": "r", "weight": 2}}, "weight"),
        }
        for name, (data, message) in cases.items():
            with self.subTest(name), self.assertRaises(InstanceConfigError) as raised:
                parse_instance_config(data)
            self.assertIn(message, str(raised.exception))


if __name__ == "__main__":
    unittest.main()
