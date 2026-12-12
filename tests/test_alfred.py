import io
import json
import sys
import unittest
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any
from unittest.mock import patch


def load_workflow() -> ModuleType:
    spec = spec_from_file_location("alfred_contexts", Path(__file__).parents[1] / "alfred/contexts.py")
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


contexts = load_workflow()

CATALOG: list[dict[str, Any]] = [
    {
        "id": "b",
        "name": "Research",
        "tabs": [
            {"id": "t1", "parentId": None, "title": "Docs", "url": "https://docs.example/", "note": "read later"},
            {"id": "t2", "parentId": "t1", "title": "", "url": "https://docs.example/api"},
        ],
    },
    {"id": "a", "name": "Admin", "tabs": []},
]


def run(*argv: str) -> Any:
    output = io.StringIO()
    with patch.object(sys, "argv", ["contexts.py", *argv]), patch("sys.stdout", output):
        assert contexts.main() == 0
    return json.loads(output.getvalue())


def fake_bridge(reply: object, token_error: str | None = None) -> SimpleNamespace:
    def load_review_token() -> str:
        if token_error:
            raise ValueError(token_error)
        return "a" * 64

    requests: list[object] = []

    def request_review(envelope: object) -> object:
        requests.append(envelope)
        return reply

    return SimpleNamespace(
        REVIEW_PROTOCOL=2, load_review_token=load_review_token, request_review=request_review, requests=requests
    )


class AlfredWorkflowTests(unittest.TestCase):
    def test_reads_only_through_review_tabs(self):
        bridge = fake_bridge({"ok": True, "result": CATALOG})
        with patch.object(contexts, "load_bridge", return_value=bridge):
            catalog = contexts.read_contexts()
        self.assertEqual([context["name"] for context in catalog], ["Admin", "Research"])
        self.assertEqual(bridge.requests, [{"v": 2, "method": "review.tabs", "token": "a" * 64}])

    def test_parked_contexts_are_left_out(self):
        catalog = [{**CATALOG[0], "state": "parked"}, {**CATALOG[1], "state": "open"}]
        with patch.object(contexts, "load_bridge", return_value=fake_bridge({"ok": True, "result": catalog})):
            self.assertEqual([context["name"] for context in contexts.read_contexts()], ["Admin"])
            self.assertEqual(run("search-tabs", "docs")["items"][0]["title"], "No matching tabs")

    def test_contexts_autocomplete_to_their_tabs(self):
        with patch.object(contexts, "read_contexts", return_value=CATALOG):
            listing = run("list", "res")
            tabs = run("list", "1/")
        self.assertEqual(listing["items"][0]["autocomplete"], "1/")
        self.assertFalse(listing["items"][0]["valid"])
        self.assertEqual([item["title"] for item in tabs["items"]], ["Docs", "↳ https://docs.example/api"])

    def test_tab_rows_copy_the_url(self):
        with patch.object(contexts, "read_contexts", return_value=CATALOG):
            result = run("search-tabs", "later")
        (item,) = result["items"]
        self.assertEqual(item["mods"]["cmd"]["arg"], "https://docs.example/")
        self.assertIn("Research", item["subtitle"])
        self.assertIn("read later", item["subtitle"])

    def test_missing_or_rejected_pairing_asks_to_pair(self):
        for bridge in (
            fake_bridge({"ok": True, "result": []}, token_error="Run pair-review"),
            fake_bridge({"ok": False, "error": "Read-only access is not approved. Pair and approve a client."}),
        ):
            with self.subTest(bridge=bridge), patch.object(contexts, "load_bridge", return_value=bridge):
                result = run("list", "")
            self.assertEqual(result["items"][0]["title"], "Pair Alfred with Context Tree")

    def test_other_failures_show_a_message(self):
        bridge = fake_bridge({"ok": True, "result": {"unexpected": True}})
        with patch.object(contexts, "load_bridge", return_value=bridge):
            result = run("search-tabs", "docs")
        self.assertEqual(result["items"][0]["title"], "Context Tree unavailable")

    def test_tab_rows_pass_ids_and_url(self):
        with patch.object(contexts, "read_contexts", return_value=CATALOG):
            (item,) = run("search-tabs", "later")["items"]
        self.assertEqual(item["arg"], "b:t1")
        self.assertEqual(item["variables"], {"CONTEXT_TREE_URL": "https://docs.example/"})

    def test_focus_activates_firefox_without_a_notification(self):
        bridge = fake_bridge({"ok": True, "result": {}})
        with (
            patch.object(contexts, "load_bridge", return_value=bridge),
            patch.object(contexts.subprocess, "run") as run_,
        ):
            self.assertEqual(contexts.focus("b:t1", "https://docs.example/"), "")
        self.assertEqual(bridge.requests[0]["method"], "review.focus")
        self.assertEqual((bridge.requests[0]["contextId"], bridge.requests[0]["tabId"]), ("b", "t1"))
        run_.assert_called_once_with(["open", "-b", "org.mozilla.firefox"], check=False)

    def test_focus_falls_back_to_opening_web_urls(self):
        bridge = fake_bridge({"ok": False, "error": "This tab is no longer open."})
        with (
            patch.object(contexts, "load_bridge", return_value=bridge),
            patch.object(contexts.subprocess, "run") as run_,
        ):
            message = contexts.focus("b:t1", "https://docs.example/")
            self.assertIn("no longer open", message)
            run_.assert_called_once_with(["open", "-b", "org.mozilla.firefox", "https://docs.example/"], check=False)
            run_.reset_mock()
            contexts.focus("b:t1", "javascript:alert(1)")
            run_.assert_not_called()

    def test_unknown_mode_is_a_usage_error(self):
        with patch.object(sys, "argv", ["contexts.py", "switch"]), patch("sys.stderr", io.StringIO()):
            self.assertEqual(contexts.main(), 2)


if __name__ == "__main__":
    unittest.main()
