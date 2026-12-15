import json
import unittest
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parent.parent
SCHEMA: dict[str, Any] = json.loads((ROOT / "api/v3.schema.json").read_text())
EXAMPLES = sorted((ROOT / "api/examples/v3").glob("*.json"))


def validator(name: str) -> Draft202012Validator:
    return Draft202012Validator({"$schema": SCHEMA["$schema"], "$defs": SCHEMA["$defs"], "$ref": f"#/$defs/{name}"})


class ReferenceValidatorTests(unittest.TestCase):
    """A second, independent JSON Schema implementation agrees with the corpus extension/schema-check.js runs."""

    def test_the_schema_is_valid_json_schema_2020_12(self) -> None:
        Draft202012Validator.check_schema(SCHEMA)

    def test_the_corpus_has_examples(self) -> None:
        self.assertTrue(EXAMPLES)

    def test_valid_examples_pass_and_invalid_examples_fail(self) -> None:
        for path in EXAMPLES:
            corpus = json.loads(path.read_text())
            check = validator(path.stem)
            for value in corpus["valid"]:
                with self.subTest(file=path.name, valid=value):
                    self.assertEqual([error.message for error in check.iter_errors(value)], [])
            for case in corpus["invalid"]:
                with self.subTest(file=path.name, why=case["why"]):
                    self.assertFalse(check.is_valid(case["value"]))


if __name__ == "__main__":
    unittest.main()
