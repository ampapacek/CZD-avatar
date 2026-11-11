"""The per-request options a retriever type declares."""

import unittest

from app.retrieval.base import OptionError, OptionSpec
from app.retrieval.registry import RETRIEVER_TYPES


class OptionSpecTests(unittest.TestCase):
    def test_values_are_checked_by_kind(self) -> None:
        number = OptionSpec("n", "N", "number", 0.0, 1.0, 0.1)
        self.assertEqual(number.check(1), 1.0)
        for bad in (1.5, -0.1, "0.5", True, None):
            with self.subTest(bad), self.assertRaises(OptionError):
                number.check(bad)
        self.assertIsNone(OptionSpec("n", "N", "number", 0.0, 1.0, nullable=True).check(None))
        self.assertIs(OptionSpec("b", "B", "boolean").check(False), False)
        with self.assertRaises(OptionError):
            OptionSpec("b", "B", "boolean").check(0)
        choice = OptionSpec("c", "C", "choice", choices=("x", "y"))
        self.assertEqual(choice.check("y"), "y")
        with self.assertRaises(OptionError):
            choice.check("z")

    def test_payload_carries_the_default_and_what_the_kind_needs(self) -> None:
        self.assertEqual(
            OptionSpec("n", "N", "number", 0.0, 1.0, 0.05, note="hint").payload(0.3),
            {
                "name": "n", "label": "N", "kind": "number", "default": 0.3, "shown": True,
                "minimum": 0.0, "maximum": 1.0, "step": 0.05, "nullable": False, "note": "hint",
            },
        )
        self.assertEqual(
            OptionSpec("c", "C", "choice", choices=("x",), shown=False).payload("x"),
            {"name": "c", "label": "C", "kind": "choice", "default": "x", "shown": False, "choices": ["x"]},
        )

    def test_every_option_defaults_to_a_config_field_of_its_name(self) -> None:
        from app.retrieval.local.config import LocalConfig
        from app.retrieval.msearch import MSearchConfig

        configs = {"msearch": MSearchConfig, "local": LocalConfig}
        for name, retriever_type in RETRIEVER_TYPES.items():
            fields = configs[name].__dataclass_fields__
            for spec in retriever_type.options:
                with self.subTest(type=name, option=spec.name):
                    self.assertIn(spec.name, fields)
            self.assertLessEqual(retriever_type.key_ignored, set(fields))


if __name__ == "__main__":
    unittest.main()
