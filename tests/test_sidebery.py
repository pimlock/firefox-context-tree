import contextlib
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from typing import Any

import lz4.block

import sidebery
from sidebery import MAGIC, SIDE_BERY, choose_window, convert, read_session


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

    def test_keeps_the_page_title_next_to_a_custom_title(self):
        named = tab("https://example.invalid/named", {"id": 1, "customTitle": "Spec"})
        plain = tab("https://example.invalid/plain", {"id": 2})
        untitled = {**named, "entries": [{"url": "https://example.invalid/untitled"}], "index": 1}
        untitled["extData"] = {SIDE_BERY: json.dumps({"id": 3, "customTitle": "Notes"})}
        group = tab("moz-extension://old-addon/sidebery/group.html#List", {"id": 4, "customTitle": "Reading"})
        rows = convert({"tabs": [named, plain, untitled, group], "selected": 1}, "Research")["tabs"]
        self.assertEqual(
            [(row["title"], row.get("label"), row.get("pageTitle")) for row in rows],
            [
                ("Spec", "Spec", "Current page"),
                ("Current page", None, None),
                ("Notes", "Notes", None),
                ("Reading", "Reading", None),
            ],
        )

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


def compressed_session(session: object) -> bytes:
    compressed: bytes = lz4.block.compress(json.dumps(session).encode())
    return MAGIC + compressed


class SideberySessionTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def write(self, name, data):
        path = self.root / name
        path.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())
        return path

    def test_reads_a_session_and_checks_its_checksum(self):
        raw = compressed_session({"windows": []})
        path = self.write("session.jsonlz4", raw)
        self.assertEqual(read_session(path, hashlib.sha256(raw).hexdigest()), {"windows": []})
        with self.assertRaisesRegex(ValueError, "checksum"):
            read_session(path, "0" * 64)

    def test_rejects_wrong_magic_corrupt_blocks_and_unexpected_json(self):
        cases = (
            (b"not a session", "sessionstore"),
            (MAGIC + b"\xff\xff\xff\x7f garbage", "truncated or corrupt"),
            (MAGIC + lz4.block.compress(b"{not json"), "valid session JSON"),
            (compressed_session([1, 2]), "no list of windows"),
        )
        for data, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                read_session(self.write("session.jsonlz4", data))

    def test_standalone_session_window_selection(self):
        window = {"tabs": [tab("about:blank", {})], "selected": 1}
        path = self.write("session.jsonlz4", compressed_session({"windows": [window, window]}))
        with self.assertRaisesRegex(ValueError, "2 windows; select one with --window"):
            choose_window(path, None, None, None)
        with self.assertRaisesRegex(ValueError, r"out of range \(1-2\)"):
            choose_window(path, None, 3, None)
        with self.assertRaisesRegex(ValueError, "--topic requires"):
            choose_window(path, "Work", None, None)
        self.assertEqual(choose_window(path, None, 2, None)[1], "Sidebery window 2")

    def test_archive_selection_and_index_validation(self):
        window = {"tabs": [tab("about:blank", {})], "selected": 1}
        raw = compressed_session({"windows": [window]})
        self.write("session.jsonlz4", raw)
        index = {"session": "session.jsonlz4", "sha256": hashlib.sha256(raw).hexdigest()}
        self.write("windows.json", {**index, "windows": [{"name": "Work", "number": 1}]})
        chosen, name, containers = choose_window(self.root, "work", None, None)
        self.assertEqual((chosen, name, containers), (window, "Work", self.root / "containers.json"))
        self.write("windows.json", {**index, "windows": [{"name": "Work", "number": 4}]})
        with self.assertRaisesRegex(ValueError, "refers to window 4, but the session has 1"):
            choose_window(self.root, "Work", None, None)
        self.write("windows.json", {"windows": "nope"})
        with self.assertRaisesRegex(ValueError, "not a valid archive index"):
            choose_window(self.root, "Work", None, None)
        (self.root / "windows.json").write_text("{")
        with self.assertRaisesRegex(ValueError, "Archive index .* is not valid JSON"):
            choose_window(self.root, "Work", None, None)


class SideberyMalformedInputTest(unittest.TestCase):
    def test_rejects_malformed_windows_and_metadata(self):
        cases: tuple[tuple[dict[str, Any], str], ...] = (
            ({"tabs": []}, "no readable tabs"),
            ({"tabs": ["x"], "selected": 1}, "no readable tabs"),
            ({"tabs": [tab("about:blank", {})], "selected": True}, "selected tab"),
            ({"tabs": [tab("about:blank", {})], "selected": 1, "isPrivate": True}, "Private windows"),
            ({"tabs": [{"extData": {SIDE_BERY: "{oops"}}], "selected": 1}, "Tab 1 has invalid Sidebery metadata"),
            ({"tabs": [{"extData": {SIDE_BERY: "[1]"}}], "selected": 1}, "invalid Sidebery metadata"),
            ({"tabs": [{"extData": {SIDE_BERY: 5}}], "selected": 1}, "invalid Sidebery metadata"),
            ({"tabs": [tab("about:blank", {"id": [1]})], "selected": 1}, "invalid Sidebery tab ID"),
            ({"tabs": [tab("about:blank", {"id": 1}), tab("about:blank", {"id": 1})], "selected": 1}, "duplicate"),
            ({"tabs": [tab("file:///etc/passwd", {})], "selected": 1}, "unsupported URL"),
            ({"tabs": [tab("about:blank", {}, userContextId="1")], "selected": 1}, "invalid container ID"),
        )
        for window, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                convert(window, "Research")

    def test_rejects_parent_cycles(self):
        for tabs in (
            [tab("about:blank", {"id": 1, "parentId": 1})],
            [tab("about:blank", {"id": 1, "parentId": 2}), tab("about:blank", {"id": 2, "parentId": 1})],
        ):
            with self.subTest(size=len(tabs)), self.assertRaisesRegex(ValueError, "cycle"):
                convert({"tabs": tabs, "selected": 1}, "Research")

    def test_missing_history_falls_back_to_a_blank_page(self):
        rows = convert(
            {"tabs": [{}, {"entries": "bad", "index": "x"}, {"entries": [{}], "index": 9}], "selected": 1}, "R"
        )
        self.assertEqual([row["url"] for row in rows["tabs"]], ["about:blank"] * 3)
        self.assertEqual(rows["tabs"][0]["title"], "New tab")

    def test_container_definition_errors(self):
        window = {"tabs": [tab("about:blank", {}, userContextId=42)], "selected": 1}
        with tempfile.TemporaryDirectory() as directory:
            containers = Path(directory) / "containers.json"
            with self.assertRaisesRegex(ValueError, "Container file not found"):
                convert(window, "Research", containers)
            for identities, message in (
                ({"version": 5}, "no list of container identities"),
                ({"identities": [{"userContextId": 42, "public": False, "name": "Hidden"}]}, "unavailable or private"),
                (
                    {"identities": [{"userContextId": 42, "public": True, "color": "red", "icon": "fruit"}]},
                    "no readable name",
                ),
                ({"identities": [{"userContextId": 42, "public": True, "name": "Research"}]}, "color or icon"),
            ):
                containers.write_text(json.dumps(identities))
                with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                    convert(window, "Research", containers)
            # Built-in containers may lack a stored name.
            containers.write_text(
                json.dumps(
                    {"identities": [{"userContextId": 2, "public": True, "color": "orange", "icon": "briefcase"}]}
                )
            )
            work = {"tabs": [tab("about:blank", {}, userContextId=2)], "selected": 1}
            self.assertEqual(convert(work, "Research", containers)["containers"][0]["name"], "Work")


class SideberyCommandLineTest(unittest.TestCase):
    def test_output_is_private_and_never_overwritten(self):
        window = {"tabs": [tab("https://example.invalid/", {})], "selected": 1}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "session.jsonlz4"
            source.write_bytes(compressed_session({"windows": [window]}))
            output = root / "import.json"
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(sidebery.run([str(source), "--output", str(output)]), 0)
            self.assertEqual(output.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(output.read_text())["tabs"][0]["url"], "https://example.invalid/")
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                self.assertEqual(sidebery.run([str(source), "--output", str(output)]), 1)
            self.assertIn("already exists", stderr.getvalue())

    def test_missing_source_is_a_clean_error(self):
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            self.assertEqual(sidebery.run(["/nonexistent/session.jsonlz4"]), 1)
        self.assertTrue(stderr.getvalue().startswith("error: "))
