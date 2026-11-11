"""Configuration that moved from `.env` to the instance config stops the app,
rather than being ignored without a word."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.config import retired_configuration


class RetiredConfigurationTests(unittest.TestCase):
    def setUp(self) -> None:
        # Run where no data/models.json exists.
        self.previous_dir = Path.cwd()
        self.tmp = tempfile.TemporaryDirectory()
        os.chdir(self.tmp.name)
        self.addCleanup(self._back)

    def _back(self) -> None:
        os.chdir(self.previous_dir)
        self.tmp.cleanup()

    def test_api_keys_and_unrelated_variables_are_fine(self) -> None:
        env = {"LLM_PROVIDER_AIUFAL_API_KEY": "k", "OPENROUTER_KEY": "k", "ADMIN_PASSWORD": "x"}
        self.assertEqual(retired_configuration(env), [])

    def test_provider_settings_in_env_are_reported(self) -> None:
        env = {
            "LLM_PROVIDER": "aiufal",
            "LLM_PROVIDERS": "aiufal",
            "LLM_PROVIDER_AIUFAL_BASE_URL": "https://x",
            "LLM_PROVIDER_AIUFAL_API_KEY_LABEL": "key",
            "LLM_PROVIDER_AIUFAL_MAX_CONCURRENCY": "4",
            "LLM_PROVIDER_AIUFAL_API_KEY": "k",
            "APP_TITLE": "Demo",
            "MODEL_METADATA_PATH": "data/models.json",
        }
        (problem,) = retired_configuration(env)
        for name in (
            "APP_TITLE",
            "LLM_PROVIDER,",
            "LLM_PROVIDERS",
            "LLM_PROVIDER_AIUFAL_BASE_URL",
            "LLM_PROVIDER_AIUFAL_API_KEY_LABEL",
            "LLM_PROVIDER_AIUFAL_MAX_CONCURRENCY",
            "MODEL_METADATA_PATH",
        ):
            self.assertIn(name, problem)
        self.assertNotIn("LLM_PROVIDER_AIUFAL_API_KEY,", problem)

    def test_a_leftover_models_file_is_reported(self) -> None:
        Path("data").mkdir()
        Path("data/models.json").write_text("{}", encoding="utf-8")
        (problem,) = retired_configuration({})
        self.assertIn("data/models.json is no longer read", problem)

    def test_the_environment_is_checked_too(self) -> None:
        with patch.dict(os.environ, {"LLM_PROVIDERS": "x"}), patch("app.config.load_env_values", return_value={}):
            self.assertEqual(len(retired_configuration()), 1)


if __name__ == "__main__":
    unittest.main()
