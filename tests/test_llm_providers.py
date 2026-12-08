import unittest
from unittest.mock import Mock, patch

from app.llm.config import parse_providers
from app.llm.providers import (
    available_llm_providers,
    clear_model_discovery_cache,
    load_provider_configs,
    provider_api_key,
    warn_missing_api_keys,
)


def _providers(*tables: dict, env: dict | None = None, force_model_refresh: bool = False) -> list[dict]:
    """The `/settings` provider dicts for these `[[providers]]` tables."""

    return available_llm_providers(parse_providers(list(tables)), env or {}, force_model_refresh)


def _response(payload: dict) -> Mock:
    response = Mock()
    response.json.return_value = payload
    response.raise_for_status.return_value = None
    return response


def _models(*ids: str, **fields: object) -> list[dict]:
    return [{"id": model_id, **fields} for model_id in ids]


class LLMProviderTests(unittest.TestCase):
    def setUp(self) -> None:
        clear_model_discovery_cache()

    def test_provider_public_models_are_scoped_per_provider(self) -> None:
        providers = _providers(
            {"id": "a", "base_url": "https://a.test", "default_model": "a-1", "models": _models("a-1", public=True)},
            {
                "id": "b",
                "base_url": "https://b.test",
                "default_model": "b/free",
                "models": [{"id": "b/free", "public": True}, {"id": "b/paid"}],
            },
        )

        b = next(provider for provider in providers if provider["id"] == "b")

        self.assertEqual(b["public_models"], ["b/free"])
        self.assertEqual(b["model_presets"], ["b/free", "b/paid"])

    def test_a_default_model_outside_the_models_is_logged(self) -> None:
        with self.assertLogs("app.llm.providers", level="WARNING") as logged:
            providers = _providers(
                {"id": "a", "base_url": "https://a.test", "default_model": "gone", "models": [{"id": "m1"}], "exclude_models": ["gone"]}
            )
        self.assertEqual(providers[0]["default_model"], "m1")
        self.assertTrue(any("gone" in line for line in logged.output))

    def test_a_missing_api_key_is_logged_as_a_warning(self) -> None:
        entries = parse_providers(
            [
                {"id": "keyed", "base_url": "https://a.test", "api_key_env": "A_KEY", "models": _models("m")},
                {"id": "unset", "base_url": "https://b.test", "api_key_env": "B_KEY", "models": _models("m")},
                {"id": "blank", "base_url": "https://c.test", "api_key_env": "C_KEY", "models": _models("m")},
                {"id": "keyless", "base_url": "https://d.test", "models": _models("m")},
            ]
        )
        with self.assertLogs("app.llm.providers", level="WARNING") as logged:
            missing = warn_missing_api_keys(entries, {"A_KEY": "secret", "C_KEY": "  "})
        self.assertEqual(missing, ["unset", "blank"])
        self.assertEqual(len(logged.output), 2)
        self.assertIn("B_KEY", logged.output[0])
        self.assertFalse(any("secret" in line for line in logged.output))

    def test_without_public_models_only_the_default_is_public(self) -> None:
        providers = _providers({"id": "a", "base_url": "https://a.test", "default_model": "m2", "models": _models("m1", "m2")})

        self.assertEqual(providers[0]["public_models"], ["m2"])

    def test_excluded_model_names_are_filtered_per_provider(self) -> None:
        response = _response(
            {
                "data": [
                    {"id": "chat-model"},
                    {"id": "rag-helper"},
                    {"id": "Embed-Large"},
                    # Near miss: merely contains an excluded id, so it must survive.
                    {"id": "my-embed-large-chat"},
                ]
            }
        )

        with patch("app.llm.providers.httpx.get", return_value=response):
            providers = _providers(
                {
                    "id": "a",
                    "base_url": "https://a.test",
                    "default_model": "chat-model",
                    "all_models_public": True,
                    "discover_models": True,
                    "exclude_models": ["rag-*", "embed-large"],
                },
                {"id": "b", "base_url": "https://b.test", "models": _models("rag-helper")},
            )

        a, b = providers
        self.assertEqual(a["model_presets"], ["chat-model", "my-embed-large-chat"])
        self.assertEqual(a["public_models"], a["model_presets"])
        # Another provider's exclusions do not apply.
        self.assertEqual(b["model_presets"], ["rag-helper"])

    def test_excluded_models_are_dropped_from_the_static_list_too(self) -> None:
        providers = _providers(
            {
                "id": "a",
                "base_url": "https://a.test",
                "default_model": "ok",
                "exclude_models": ["hidden"],
                "models": _models("hidden", "ok", public=True),
            }
        )

        self.assertEqual(providers[0]["model_presets"], ["ok"])
        self.assertEqual(providers[0]["public_models"], ["ok"])

    def test_public_provider_dicts_do_not_expose_api_keys(self) -> None:
        providers = _providers(
            {"id": "a", "base_url": "https://a.test", "api_key_env": "A_KEY", "default_model": "m"},
            env={"A_KEY": "secret-token"},
        )

        self.assertNotIn("api_key", providers[0])
        self.assertNotIn("secret-token", str(providers[0]))

    def test_provider_api_key_is_read_from_the_named_variable(self) -> None:
        providers = load_provider_configs(
            parse_providers(
                [
                    {"id": "a", "base_url": "https://a.test", "api_key_env": "A_KEY", "default_model": "m"},
                    {"id": "b", "base_url": "https://b.test", "default_model": "m"},
                ]
            ),
            {"A_KEY": " secret-token "},
        )

        self.assertEqual(provider_api_key("a", providers), "secret-token")
        self.assertEqual(provider_api_key("b", providers), "")

    def test_provider_payload_includes_declared_context_windows_for_its_models(self) -> None:
        providers = _providers(
            {
                "id": "a",
                "base_url": "https://a.test",
                "default_model": "a-1",
                "models": [{"id": "a-1", "context_window": 4500}, {"id": "a-unknown"}],
            },
            {"id": "b", "base_url": "https://b.test", "models": [{"id": "b-1", "context_window": 8192}]},
        )

        a, b = providers
        self.assertEqual(a["model_context_windows"], {"a-1": 4500})
        self.assertEqual(b["model_context_windows"], {"b-1": 8192})

    def test_metadata_of_a_model_outside_the_discovered_list_is_kept(self) -> None:
        # An admin may type a model id by hand; its declaration still applies.
        response = _response({"data": [{"id": "listed"}]})
        reasoning = {"param": "reasoning_effort", "efforts": ["low", "high"]}

        with patch("app.llm.providers.httpx.get", return_value=response):
            providers = _providers(
                {
                    "id": "a",
                    "base_url": "https://a.test",
                    "discover_models": True,
                    "models": [{"id": "typed", "context_window": 9000, "reasoning": reasoning}],
                }
            )

        self.assertEqual(providers[0]["model_presets"], ["listed"])
        self.assertEqual(providers[0]["model_context_windows"], {"typed": 9000})
        self.assertEqual(providers[0]["model_reasoning"]["typed"]["efforts"], ["low", "high"])

    def test_provider_context_window_default_applies_to_all_provider_models(self) -> None:
        providers = _providers(
            {
                "id": "a",
                "base_url": "https://a.test",
                "default_model": "m1",
                "context_window": 50000,
                "models": [{"id": "m1"}, {"id": "m2"}, {"id": "m3", "context_window": 4096}],
            }
        )

        self.assertEqual(providers[0]["default_context_window_tokens"], 50000)
        self.assertEqual(providers[0]["model_context_windows"], {"m1": 50000, "m2": 50000, "m3": 4096})

    def test_model_info_context_windows_are_discovered_from_the_configured_url(self) -> None:
        models_response = _response({"data": [{"id": "mini"}, {"id": "thinker"}]})
        model_info_response = _response(
            {
                "data": [
                    {"model_name": "mini", "model_info": {"context_size": 128000}},
                    {"model_name": "thinker", "model_info": {"context_size": "64000"}},
                ]
            }
        )

        with patch("app.llm.providers.httpx.get", side_effect=[models_response, model_info_response]) as get:
            providers = _providers(
                {
                    "id": "a",
                    "base_url": "https://a.test/v1",
                    "default_model": "mini",
                    "discover_models": True,
                    "model_info_url": "https://a.test/v1/model/info",
                }
            )

        self.assertEqual(get.call_count, 2)
        self.assertEqual(get.call_args.args[0], "https://a.test/v1/model/info")
        self.assertEqual(providers[0]["model_presets"], ["mini", "thinker"])
        self.assertEqual(providers[0]["model_context_windows"], {"mini": 128000, "thinker": 64000})

    def test_nothing_beyond_the_model_list_is_asked_unless_configured(self) -> None:
        # No service is recognised by its id or URL: without `model_info_url` and
        # `discover_catalog`, only `/models` is read.
        with patch("app.llm.providers.httpx.get", return_value=_response({"data": [{"id": "mini"}]})) as get:
            providers = _providers(
                {"id": "einfra", "base_url": "https://llm.ai.e-infra.cz/v1", "discover_models": True},
                {"id": "openrouter", "base_url": "https://openrouter.ai/api/v1", "models": _models("x/y")},
            )

        self.assertEqual(get.call_count, 1)
        self.assertEqual(get.call_args.args[0], "https://llm.ai.e-infra.cz/v1/models")
        self.assertEqual(providers[0]["model_reasoning"], {})
        self.assertEqual(providers[1]["model_reasoning"], {})

    def test_reasoning_support_is_discovered_from_the_catalogue(self) -> None:
        response = _response(
            {
                "data": [
                    {
                        "id": "openai/gpt-5.4",
                        "supported_parameters": ["reasoning", "reasoning_effort"],
                        "reasoning": {
                            "mandatory": False,
                            "supported_efforts": ["xhigh", "high", "medium", "low", "none"],
                            "default_effort": "medium",
                        },
                    },
                    {
                        "id": "openai/gpt-oss-120b",
                        "supported_parameters": ["reasoning", "reasoning_effort"],
                        # Mandatory and still listing "none" is how OpenRouter's own
                        # catalogue reads for this model; sending it is a 400.
                        "reasoning": {"mandatory": True, "supported_efforts": ["high", "medium", "low", "none"]},
                    },
                    {"id": "anthropic/claude-haiku-4.5", "reasoning": {"mandatory": False}},
                    {"id": "meta-llama/llama-4-scout", "reasoning": None},
                    {"id": "openai/gpt-5-nano", "reasoning": {"mandatory": True, "supported_efforts": ["high"]}},
                ]
            }
        )

        with patch("app.llm.providers.httpx.get", return_value=response) as get:
            providers = _providers(
                {
                    "id": "router",
                    "base_url": "https://router.test/api/v1",
                    "default_model": "openai/gpt-5.4",
                    "discover_catalog": True,
                    "models": [
                        {"id": "openai/gpt-5.4"},
                        {"id": "openai/gpt-oss-120b"},
                        {"id": "anthropic/claude-haiku-4.5"},
                        {"id": "meta-llama/llama-4-scout"},
                        {
                            "id": "openai/gpt-5-nano",
                            "reasoning": {
                                "param": "reasoning",
                                "efforts": ["minimal", "low"],
                                "mandatory": True,
                                "note": "probed",
                            },
                        },
                    ],
                }
            )

        discovered = providers[0]["model_reasoning"]

        self.assertEqual(get.call_args.args[0], "https://router.test/api/v1/models")
        # Published high-to-low, shown cheapest first.
        self.assertEqual(discovered["openai/gpt-5.4"]["efforts"], ["none", "low", "medium", "high", "xhigh"])
        self.assertFalse(discovered["openai/gpt-5.4"]["mandatory"])
        # Nothing is sent for a user who never touches the selector.
        self.assertIsNone(discovered["openai/gpt-5.4"]["default"])
        # A mandatory model keeps no off switch, whatever the catalogue says.
        self.assertEqual(discovered["openai/gpt-oss-120b"]["efforts"], ["low", "medium", "high"])
        # It reasons either way, so the untouched selector asks for the cheapest
        # level rather than leaving it at the catalogue's "medium".
        self.assertEqual(discovered["openai/gpt-oss-120b"]["default"], "low")
        # "Reasons, but not by effort level" is nothing we can express: no
        # control, no parameter, exactly as before discovery existed.
        self.assertNotIn("anthropic/claude-haiku-4.5", discovered)
        self.assertNotIn("meta-llama/llama-4-scout", discovered)
        # A hand-written declaration is a correction, so it wins.
        self.assertEqual(discovered["openai/gpt-5-nano"]["efforts"], ["minimal", "low"])
        self.assertEqual(discovered["openai/gpt-5-nano"]["note"], "probed")

    def test_catalogue_context_length_is_imported_under_the_provider_ceiling(self) -> None:
        response = _response(
            {
                "data": [
                    # Smaller than the provider default: the case worth importing,
                    # because assuming 60000 for it was over-packing the prompt.
                    {"id": "small/model", "context_length": 32768},
                    # A capacity nothing here can spend. Held at the ceiling.
                    {"id": "huge/model", "context_length": 1048576},
                    # Nonsense and absent both leave the provider default standing.
                    {"id": "broken/model", "context_length": "lots"},
                    {"id": "quiet/model"},
                ]
            }
        )
        table = {
            "id": "router",
            "base_url": "https://router.test/api/v1",
            "default_model": "small/model",
            "discover_catalog": True,
            "context_window": 60000,
            "models": _models("small/model", "huge/model", "broken/model", "quiet/model"),
        }

        with patch("app.llm.providers.httpx.get", return_value=response):
            providers = _providers(table)

        self.assertEqual(
            providers[0]["model_context_windows"],
            {"small/model": 32768, "huge/model": 60000, "broken/model": 60000, "quiet/model": 60000},
        )

        # Raising the ceiling is how the big windows get used on purpose.
        clear_model_discovery_cache()
        with patch("app.llm.providers.httpx.get", return_value=response):
            raised = _providers({**table, "max_context_window": 200000})

        self.assertEqual(raised[0]["model_context_windows"]["huge/model"], 200000)
        self.assertEqual(raised[0]["model_context_windows"]["small/model"], 32768)

    def test_model_info_context_windows_obey_the_same_ceiling(self) -> None:
        # One policy for the field, whichever endpoint published it.
        models_response = _response({"data": [{"id": "kimi"}, {"id": "mini"}]})
        model_info_response = _response(
            {
                "data": [
                    {"model_name": "kimi", "model_info": {"context_size": 1048576}},
                    {"model_name": "mini", "model_info": {"context_size": 32768}},
                ]
            }
        )

        with patch("app.llm.providers.httpx.get", side_effect=[models_response, model_info_response]):
            providers = _providers(
                {
                    "id": "a",
                    "base_url": "https://a.test/v1",
                    "default_model": "mini",
                    "discover_models": True,
                    "model_info_url": "https://a.test/v1/model/info",
                    "context_window": 60000,
                }
            )

        self.assertEqual(providers[0]["model_context_windows"], {"kimi": 60000, "mini": 32768})

    def test_catalogue_is_read_once_for_reasoning_and_context(self) -> None:
        response = _response(
            {
                "data": [
                    {
                        "id": "openai/gpt-5.4",
                        "context_length": 40000,
                        "reasoning": {"mandatory": True, "supported_efforts": ["high", "low"]},
                    }
                ]
            }
        )

        with patch("app.llm.providers.httpx.get", return_value=response) as get:
            providers = _providers(
                {
                    "id": "router",
                    "base_url": "https://router.test/api/v1",
                    "discover_catalog": True,
                    "models": _models("openai/gpt-5.4"),
                }
            )

        # Both facts come from the same records, so they cost one request.
        self.assertEqual(get.call_count, 1)
        self.assertEqual(providers[0]["model_context_windows"], {"openai/gpt-5.4": 40000})
        self.assertEqual(providers[0]["model_reasoning"]["openai/gpt-5.4"]["default"], "low")

    def test_unreachable_catalogue_leaves_reasoning_undeclared(self) -> None:
        with patch("app.llm.providers.httpx.get", side_effect=RuntimeError("boom")):
            providers = _providers(
                {
                    "id": "router",
                    "base_url": "https://router.test/api/v1",
                    "discover_catalog": True,
                    "models": _models("openai/gpt-5.4"),
                }
            )

        # No selector and no parameter, rather than a startup failure.
        self.assertEqual(providers[0]["model_reasoning"], {})
        self.assertEqual(providers[0]["model_presets"], ["openai/gpt-5.4"])

    def test_all_models_public_exposes_all_discovered_models(self) -> None:
        response = _response({"data": [{"id": "model-a"}, {"id": "model-b"}]})

        with patch("app.llm.providers.httpx.get", return_value=response):
            providers = _providers(
                {
                    "id": "a",
                    "base_url": "https://a.test",
                    "default_model": "gone-model",
                    "all_models_public": True,
                    "discover_models": True,
                    "models": _models("stale-model"),
                }
            )

        a = providers[0]
        self.assertEqual(a["model_presets"], ["model-a", "model-b"])
        self.assertEqual(a["public_models"], a["model_presets"])
        self.assertEqual(a["default_model"], "model-a")

    def test_declared_models_are_the_fallback_when_discovery_fails(self) -> None:
        with patch("app.llm.providers.httpx.get", side_effect=RuntimeError("offline")):
            providers = _providers(
                {
                    "id": "a",
                    "base_url": "https://a.test",
                    "default_model": "default-model",
                    "all_models_public": True,
                    "discover_models": True,
                    "models": _models("fallback-a", "fallback-b"),
                }
            )

        a = providers[0]
        self.assertEqual(a["model_presets"], ["default-model", "fallback-a", "fallback-b"])
        self.assertEqual(a["public_models"], a["model_presets"])
        self.assertEqual(a["default_model"], "default-model")

    def test_discovery_cache_uses_ttl_until_forced(self) -> None:
        table = {"id": "a", "base_url": "https://a.test", "all_models_public": True, "discover_models": True}
        env = {"LLM_MODELS_CACHE_TTL_SECONDS": "3600"}
        responses = [_response({"data": [{"id": "first-model"}]}), _response({"data": [{"id": "second-model"}]})]

        with patch("app.llm.providers.httpx.get", side_effect=responses) as get:
            first = _providers(table, env=env)
            cached = _providers(table, env=env)
            refreshed = _providers(table, env=env, force_model_refresh=True)

        self.assertEqual(get.call_count, 2)
        self.assertEqual(first[0]["model_presets"], ["first-model"])
        self.assertEqual(cached[0]["model_presets"], ["first-model"])
        self.assertEqual(refreshed[0]["model_presets"], ["second-model"])

    def test_a_provider_ttl_overrides_the_global_one(self) -> None:
        table = {"id": "a", "base_url": "https://a.test", "discover_models": True, "models_cache_ttl_seconds": 0}
        responses = [_response({"data": [{"id": "first-model"}]}), _response({"data": [{"id": "second-model"}]})]

        with patch("app.llm.providers.httpx.get", side_effect=responses) as get:
            _providers(table, env={"LLM_MODELS_CACHE_TTL_SECONDS": "3600"})
            second = _providers(table, env={"LLM_MODELS_CACHE_TTL_SECONDS": "3600"})

        self.assertEqual(get.call_count, 2)
        self.assertEqual(second[0]["model_presets"], ["second-model"])

    def test_ui_options_reach_the_provider_payload(self) -> None:
        providers = _providers(
            {
                "id": "a",
                "name": "Service A",
                "base_url": "https://a.test",
                "api_key_label": "Service A key",
                "streaming": False,
                "curated_model_filter": True,
                "reasoning": {"efforts": ["low", "high"]},
                "models": [{"id": "a/free", "display_name": "Free route"}, {"id": "a/other"}],
            },
            {"id": "b", "base_url": "https://b.test"},
        )

        a, b = providers
        self.assertEqual(a["label"], "Service A")
        self.assertEqual(a["api_key_label"], "Service A key")
        self.assertFalse(a["supports_streaming"])
        self.assertTrue(a["curated_model_filter"])
        self.assertEqual(a["model_display_names"], {"a/free": "Free route"})
        self.assertEqual(a["reasoning_default"]["efforts"], ["low", "high"])
        # Defaults: named by its id, streaming, no filter, nothing declared.
        self.assertEqual(b["label"], "b")
        self.assertEqual(b["api_key_label"], "API key")
        self.assertTrue(b["supports_streaming"])
        self.assertFalse(b["curated_model_filter"])
        self.assertEqual(b["model_display_names"], {})
        self.assertIsNone(b["reasoning_default"])


if __name__ == "__main__":
    unittest.main()
