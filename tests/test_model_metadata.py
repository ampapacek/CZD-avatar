"""`[[providers]]` and `[[providers.models]]` — what the instance config says
about a provider's models: context window plus reasoning.

Model facts come from here and, where a provider publishes them, from its own
catalogue (see `test_llm_providers`). The config is the override, so these tests
pin how a declaration is read and that an unusable one stops the app with a
message instead of being dropped silently.
"""

import unittest

from app.llm.config import ProviderConfigError, parse_providers


def _provider(**fields: object) -> dict:
    return {"id": "p", "base_url": "https://p.test", **fields}


def _model(model_id: str = "m", **fields: object):
    """The parsed entry of one declared model."""

    return parse_providers([_provider(models=[{"id": model_id, **fields}])])[0].model(model_id)


def _reasoning(**declaration: object):
    return _model(reasoning=declaration).reasoning


class ProviderConfigTests(unittest.TestCase):
    def test_no_providers_is_allowed(self) -> None:
        self.assertEqual(parse_providers(None), ())
        self.assertEqual(parse_providers([]), ())

    def test_defaults(self) -> None:
        provider = parse_providers([_provider()])[0]
        self.assertEqual(provider.name, "p")
        self.assertEqual(provider.api_key_label, "API key")
        self.assertTrue(provider.streaming)
        self.assertFalse(provider.discover_models)
        self.assertFalse(provider.discover_catalog)
        self.assertFalse(provider.curated_model_filter)
        self.assertEqual(provider.models, ())

    def test_invalid_provider_tables_are_refused(self) -> None:
        cases = {
            "not a table": (["x"], "must be a table"),
            "no id": ([{"base_url": "https://p.test"}], "'id'"),
            "id not normalised": ([_provider(id="AI Ufal")], "a-z, 0-9"),
            "no base_url": ([{"id": "p"}], "'base_url'"),
            "unknown key": ([_provider(api_key="secret")], "unknown key(s) api_key"),
            "duplicate id": ([_provider(), _provider()], "duplicate provider id"),
            "flag not a bool": ([_provider(streaming="yes")], "'streaming'"),
            "bad exclude_models": ([_provider(exclude_models="rag-*")], "'exclude_models'"),
            "bad ttl": ([_provider(models_cache_ttl_seconds=-1)], "'models_cache_ttl_seconds'"),
            "models not a list": ([_provider(models={"id": "m"})], "models must be a list"),
            "duplicate model": ([_provider(models=[{"id": "m"}, {"id": "m"}])], "duplicate model id"),
            "unknown model key": ([_provider(models=[{"id": "m", "max_context_window": 9000}])], "unknown key(s)"),
        }
        for name, (raw, message) in cases.items():
            with self.subTest(name), self.assertRaises(ProviderConfigError) as caught:
                parse_providers(raw)
            self.assertIn(message, str(caught.exception))

    def test_reads_context_windows_and_reasoning_per_model_and_per_provider(self) -> None:
        provider = parse_providers(
            [
                _provider(
                    context_window=16000,
                    max_context_window=200000,
                    reasoning={"efforts": ["low", "high"]},
                    models=[
                        {
                            "id": "m",
                            "context_window": 65500,
                            "reasoning": {"param": "reasoning", "efforts": ["none", "low"], "default": "none"},
                        }
                    ],
                )
            ]
        )[0]
        model = provider.model("m")
        self.assertEqual(model.context_window, 65500)
        self.assertEqual(model.reasoning.efforts, ("none", "low"))
        self.assertEqual(model.reasoning.default, "none")
        self.assertEqual(provider.context_window, 16000)
        self.assertEqual(provider.max_context_window, 200000)
        self.assertEqual(provider.reasoning.param, "reasoning_effort")

    def test_context_window_and_reasoning_are_independent(self) -> None:
        # A model may declare either half, or neither.
        self.assertEqual(_model(context_window=8192).context_window, 8192)
        self.assertIsNone(_model(context_window=8192).reasoning)
        self.assertIsNone(_model(reasoning={"efforts": ["low"]}).context_window)
        self.assertIsNone(_model().context_window)
        self.assertIsNone(_model().reasoning)

    def test_unusable_context_windows_are_refused(self) -> None:
        for value in ("4096", 512, "many", 8192.5, True):
            with self.subTest(value=value), self.assertRaises(ProviderConfigError) as caught:
                _model(context_window=value)
            self.assertIn("context_window", str(caught.exception))

    def test_unusable_reasoning_declarations_are_refused(self) -> None:
        cases = {
            "bad param": {"param": "think_harder", "efforts": ["low"]},
            "says nothing": {"efforts": []},
            "bad default": {"efforts": ["low"], "default": "extreme"},
            "efforts not a list": {"efforts": "low"},
            "unknown key": {"efforts": ["low"], "levels": ["low"]},
        }
        for name, declaration in cases.items():
            with self.subTest(name), self.assertRaises(ProviderConfigError) as caught:
                _reasoning(**declaration)
            self.assertIn("model m reasoning", str(caught.exception))
        with self.assertRaises(ProviderConfigError):
            _model(reasoning="low")

    def test_reasoning_without_efforts_is_kept_when_it_is_mandatory(self) -> None:
        # "Reasons anyway, but we cannot steer it" — no control, trace still shown.
        support = _reasoning(mandatory=True, note="gateway drops it")
        self.assertEqual(support.efforts, ())
        self.assertFalse(support.controllable)
        self.assertTrue(support.mandatory)
        self.assertEqual(support.note, "gateway drops it")
        self.assertEqual(support.payload("high"), {})

    def test_mandatory_reasoning_loses_its_off_switch(self) -> None:
        # `openai/gpt-oss-120b` shipped `mandatory` alongside "none", and
        # OpenRouter answers "none" with a 400 that killed every answer. The
        # steerable levels survive; the switch that cannot work does not.
        support = _reasoning(mandatory=True, efforts=["none", "off", "low", "high"], default="none")
        self.assertEqual(support.efforts, ("low", "high"))
        # The default went with it rather than being sent as an unlisted value.
        self.assertIsNone(support.default)
        self.assertEqual(support.payload("none"), {})
        # It does not fall back to sending nothing either: the model reasons
        # regardless, so the derived default is the cheapest level it accepts.
        self.assertEqual(support.payload(None), {"reasoning_effort": "low"})

    def test_the_default_effort_is_derived_from_whether_reasoning_is_mandatory(self) -> None:
        # The whole rule in one place. Lowering a mandatory model changes only
        # how much it thinks; sending anything to an optional one changes
        # whether it thinks at all, which is not ours to decide.
        forced = _reasoning(mandatory=True, efforts=["high", "medium", "low"])
        optional = _reasoning(efforts=["none", "low", "high"])
        unsteerable = _reasoning(mandatory=True)
        declared = _reasoning(mandatory=True, efforts=["low", "high"], default="high")

        # Cheapest of what it accepts, not the first one listed.
        self.assertEqual(forced.effective_default, "low")
        self.assertEqual(forced.payload(None), {"reasoning_effort": "low"})
        # An off switch exists, so leaving it alone is a real choice: say nothing.
        self.assertIsNone(optional.effective_default)
        self.assertEqual(optional.payload(None), {})
        # Reasons anyway and takes no levels: there is nothing to send.
        self.assertIsNone(unsteerable.effective_default)
        self.assertEqual(unsteerable.payload(None), {})
        # A declared default overrules the rule, which is what it is for.
        self.assertEqual(declared.effective_default, "high")

    def test_optional_reasoning_keeps_its_off_switch(self) -> None:
        support = _reasoning(efforts=["none", "high"], default="none")
        self.assertEqual(support.efforts, ("none", "high"))
        self.assertEqual(support.payload(None), {"reasoning_effort": "none"})


if __name__ == "__main__":
    unittest.main()
