import tempfile
import threading
import unittest
from pathlib import Path

from app.stores.placeholders import load_placeholders, save_placeholder
from app.stores.prompt_presets import load_prompt_presets, save_prompt_preset


def _run_threads(target, count: int) -> None:
    threads = [threading.Thread(target=target, args=(index,)) for index in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()


class StoreConcurrencyTests(unittest.TestCase):
    def test_concurrent_preset_saves_are_not_lost(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "presets.json"
            _run_threads(
                lambda i: save_prompt_preset(
                    path, name=f"p{i}", system_prompt="s" * 20000, user_prompt_template="u", wp_id="x"
                ),
                30,
            )
            self.assertEqual(30, len(load_prompt_presets(path)))

    def test_concurrent_placeholder_saves_are_not_lost(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "placeholders.json"
            _run_threads(
                lambda i: save_placeholder(path, name=f"ph{i}", label="x", default="d" * 20000),
                30,
            )
            self.assertEqual(30, len(load_placeholders(path)))


if __name__ == "__main__":
    unittest.main()
