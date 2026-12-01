import json
import tempfile
import unittest
from pathlib import Path

from sidebery import SIDE_BERY, convert


def tab(url, metadata, **extra):
    return {
        "entries": [{"url": "https://example.invalid/past"}, {"url": url, "title": "Current page"}],
        "index": 2,
        "extData": {SIDE_BERY: json.dumps(metadata)},
        **extra,
    }


class SideberyImportTest(unittest.TestCase):
    def test_keeps_current_entry_tree_pins_container_and_selection(self):
        root = tab("https://example.invalid/root", {"id": 51, "folded": True}, pinned=True)
        child = tab("https://example.invalid/child", {"id": 7, "parentId": 51}, userContextId=42)
        with tempfile.TemporaryDirectory() as directory:
            containers = Path(directory) / "containers.json"
            containers.write_text(
                json.dumps(
                    {
                        "identities": [
                            {
                                "userContextId": 42,
                                "public": True,
                                "name": "Research",
                                "color": "blue",
                                "icon": "briefcase",
                            }
                        ]
                    }
                )
            )
            result = convert({"tabs": [root, child], "selected": 2}, "Research", containers)

        self.assertEqual(
            [row["url"] for row in result["tabs"]],
            [
                "https://example.invalid/root",
                "https://example.invalid/child",
            ],
        )
        parent, leaf = result["tabs"]
        self.assertEqual(leaf["parentId"], parent["id"])
        self.assertTrue(parent["pinned"] and parent["folded"])
        self.assertFalse(parent["active"])
        self.assertTrue(leaf["active"])
        self.assertEqual(leaf["containerId"], "42")
        self.assertEqual(result["containers"], [{"id": "42", "name": "Research", "color": "blue", "icon": "briefcase"}])

    def test_rejects_missing_parent_or_container_definition(self):
        child = tab("about:blank", {"id": 7, "parentId": 51}, userContextId=42)
        with self.assertRaisesRegex(ValueError, "missing Sidebery parent"):
            convert({"tabs": [child], "selected": 1}, "Research")
        child["extData"][SIDE_BERY] = json.dumps({"id": 7})
        with self.assertRaisesRegex(ValueError, "containers.json"):
            convert({"tabs": [child], "selected": 1}, "Research")

    def test_turns_sidebery_group_page_into_portable_group(self):
        group = tab("moz-extension://old-addon/sidebery/group.html#Reading%20list", {"id": 2, "folded": True})
        row = convert({"tabs": [group], "selected": 1}, "Research")["tabs"][0]
        self.assertTrue(row["group"])
        self.assertTrue(row["folded"])
        self.assertEqual(row["title"], "Reading list")
        self.assertNotIn("url", row)
