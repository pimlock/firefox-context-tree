"""The Alfred workflow: a plist that runs alfred/context-tree.sh, which runs `context-tree alfred ...`."""

import json
import plistlib
import shutil
import subprocess
import time
import unittest
import zipfile
from pathlib import Path
from typing import Any

from bridge_fixture import BIN, CHROME_ORIGIN, REPO, BridgeTestCase, FakeFirefox, bridge_env

WORKFLOW = REPO / "alfred"
CMD, ALT = 1048576, 524288


def plist() -> dict[str, Any]:
    with (WORKFLOW / "info.plist").open("rb") as file:
        value: dict[str, Any] = plistlib.load(file)
    return value


class WorkflowFileTests(unittest.TestCase):
    def test_info_plist_is_valid(self):
        if not shutil.which("plutil"):
            self.skipTest("plutil is macOS only")
        subprocess.run(["plutil", "-lint", str(WORKFLOW / "info.plist")], check=True, capture_output=True)

    def test_keywords_run_the_binary_through_the_wrapper(self):
        workflow = plist()
        objects = {item["uid"]: item for item in workflow["objects"]}
        filters = {
            item["config"]["keyword"]: item for item in objects.values() if item["type"].endswith("scriptfilter")
        }
        self.assertEqual(set(filters), {"bw", "bwt"})
        self.assertEqual(filters["bw"]["config"]["script"], '/bin/sh ./context-tree.sh contexts "$1"')
        self.assertEqual(filters["bwt"]["config"]["script"], '/bin/sh ./context-tree.sh tabs "$1"')
        run = next(item for item in objects.values() if item["type"] == "alfred.workflow.action.script")
        self.assertEqual(run["config"]["script"], '/bin/sh ./context-tree.sh run "$1"')
        for script_filter in filters.values():
            links = {
                (link["modifiers"], objects[link["destinationuid"]]["type"])
                for link in workflow["connections"][script_filter["uid"]]
            }
            self.assertEqual(
                links,
                {
                    (0, "alfred.workflow.action.script"),
                    (CMD, "alfred.workflow.output.clipboard"),
                    (ALT, "alfred.workflow.action.script"),
                },
            )
        [conditional] = [objects[link["destinationuid"]] for link in workflow["connections"][run["uid"]]]
        outputs = {
            condition["matchstring"]: objects[link["destinationuid"]]["type"]
            for condition in conditional["config"]["conditions"]
            for link in workflow["connections"][conditional["uid"]]
            if link["sourceoutputuid"] == condition["uid"]
        }
        self.assertEqual(
            outputs, {"largetype": "alfred.workflow.output.largetype", "notify": "alfred.workflow.output.notification"}
        )

    def test_nothing_needs_python_or_uv(self):
        for path in WORKFLOW.iterdir():
            text = path.read_text()
            self.assertNotIn("uv ", text, path)
            self.assertNotIn("python", text.lower(), path)
        self.assertEqual(sorted(path.name for path in WORKFLOW.iterdir()), ["context-tree.sh", "info.plist"])

    def test_package_is_a_zip_with_the_plist_at_its_root(self):
        if not shutil.which("plutil") or not shutil.which("zip"):
            self.skipTest("needs plutil and zip")
        subprocess.run([str(REPO / "scripts/alfred.sh")], check=True, capture_output=True)
        with zipfile.ZipFile(REPO / "dist/Firefox-Contexts.alfredworkflow") as package:
            self.assertEqual(sorted(package.namelist()), ["context-tree.sh", "info.plist"])


class WrapperTests(BridgeTestCase):
    def wrapper(self, *args: str, binary: str) -> Any:
        result = subprocess.run(
            ["/bin/sh", str(WORKFLOW / "context-tree.sh"), *args],
            capture_output=True,
            text=True,
            env=bridge_env(self.root, CONTEXT_TREE_BIN=binary),
            check=True,
        )
        return json.loads(result.stdout)

    def test_a_missing_binary_gets_an_install_row(self):
        missing = str(self.root / "missing")
        [row] = self.wrapper("tabs", "fix", binary=missing)["items"]
        self.assertEqual(row["title"], "Install the context-tree command")
        self.assertIn("brew install pimlock/tap/context-tree", row["subtitle"])
        self.assertFalse(row["valid"])
        output = self.wrapper("run", "focus\tc9\tt1", binary=missing)["alfredworkflow"]
        self.assertEqual(output["variables"], {"ct_output": "notify"})

    def test_the_wrapper_passes_queries_to_the_binary(self):
        [row] = self.wrapper("tabs", "", binary=str(BIN))["items"]
        self.assertEqual(row["title"], "Search tabs")


class ScriptFilterTests(BridgeTestCase):
    def alfred(self, *args: str) -> Any:
        result = self.cli("alfred", *args)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def rows(self, *args: str) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = self.alfred(*args)["items"]
        return items

    def connected(self, write: bool = False) -> FakeFirefox:
        firefox = self.firefox()
        self.paired(firefox, "alfred", write=write)
        return firefox

    def test_host_down_and_unpaired_rows(self):
        [row] = self.rows("tabs", "fix")
        self.assertEqual(row["title"], "Context Tree is not connected")
        notification = self.alfred("run", "open\tc9")["alfredworkflow"]["arg"]
        self.assertEqual(notification, f"{row['title']}. {row['subtitle']}")
        command = row["subtitle"].split("run: ")[1]
        self.assertTrue(command.endswith("context-tree doctor"), command)
        self.assertEqual((row["text"], row["valid"]), ({"copy": command, "largetype": command}, False))
        firefox = self.firefox()
        [row] = self.rows("tabs", "fix")
        self.assertEqual((row["title"], row["arg"], row["valid"]), ("Pair Alfred with Context Tree", "pair", True))
        self.assertIn("context-tree pair alfred", row["subtitle"])
        output = self.alfred("run", "pair")["alfredworkflow"]
        self.assertEqual(output["variables"], {"ct_output": "largetype"})
        pair = firefox.requests[-1]["request"]["params"]
        self.assertEqual(pair["name"], "Alfred")
        self.assertNotIn("write", pair)
        code = firefox.clients[pair["digest"]]["code"]
        self.assertIn(code, output["arg"])
        self.assertTrue((self.root / "home/.context-tree/clients/alfred.token").is_file())
        [row] = self.rows("tabs", "fix")
        self.assertEqual(row["title"], f"Waiting for approval in Firefox: code {code}")
        firefox.approve_client("Alfred")
        self.assertEqual(self.rows("tabs", "fix")[0]["title"], "Fix login")

    def test_rows_and_notifications_name_the_browser_that_runs(self):
        chrome = self.firefox(CHROME_ORIGIN)
        name = "a Chromium-based browser"
        shown = [self.alfred("tabs", "fix"), self.alfred("run", "pair")]
        waiting = self.alfred("tabs", "fix")
        self.assertIn(f"Waiting for approval in {name}: code", waiting["items"][0]["title"])
        chrome.approve_client("Alfred")
        shown += [waiting, self.alfred("tabs", "fix"), self.alfred("tabs", "@c9/t2 ")]
        self.paired(chrome, "alfred", write=True)
        shown += [self.alfred("tabs", "@c9/t2 "), self.alfred("tabs", "@c9/t2 note read")]
        chrome.clients.clear()
        shown.append(self.alfred("tabs", "fix"))
        self.assertIn("A Chromium-based browser no longer accepts", shown[-1]["items"][0]["subtitle"])
        for output in shown:
            for row in output.get("items", []):
                # The icon of a browser installed here, as this host's own is unknown.
                row.pop("icon", None)
        self.assertNotIn("Firefox", json.dumps(shown))

    def test_a_tab_used_in_the_future_shows_no_age(self):
        # The clock was ahead then, or is behind now.
        firefox = self.connected()
        for context in firefox.contexts:
            for tab in context["tabs"]:
                tab["lastUsedAt"] = int(time.time() * 1000) + 86_400_000
        for row in self.rows("tabs", "login"):
            self.assertNotIn("used", row["subtitle"])

    def test_tab_rows_show_context_trail_times_and_actions(self):
        self.connected()
        rows = self.rows("tabs", "login")
        self.assertEqual([row["uid"] for row in rows], ["c9:t1", "c9:t2"])
        top, child = rows
        self.assertEqual(top["title"], "Fix login")
        self.assertTrue(top["subtitle"].startswith("PR reviews · example.com · opened "), top["subtitle"])
        self.assertIn(" · used ", top["subtitle"])
        self.assertEqual(top["arg"], "focus\tc9\tt1\thttps://example.com/pull/12")
        self.assertEqual(top["autocomplete"], "@c9/t1 ")
        self.assertEqual(top["mods"]["cmd"]["arg"], "https://example.com/pull/12")
        self.assertEqual(top["mods"]["alt"]["arg"], "close\tc9\tt1")
        self.assertEqual(top["text"]["copy"], "https://example.com/pull/12")
        self.assertEqual(child["title"], "↳ Diff")
        self.assertTrue(child["subtitle"].startswith("PR reviews › Fix login · ✎ check the login tests · example.com"))
        self.assertEqual(self.rows("tabs", "nothing matches")[0]["title"], "No matching tabs")
        self.assertEqual(self.rows("tabs", "flights")[0]["uid"], "c2:t5", "parked contexts are searched too")

    def test_a_tab_whose_page_failed_to_load_says_so(self):
        self.connected().contexts[0]["tabs"][0]["failed"] = True
        subtitle = self.rows("tabs", "login")[0]["subtitle"]
        self.assertTrue(subtitle.startswith("PR reviews · example.com · couldn't load · opened "), subtitle)

    def test_command_return_only_ever_copies_text_because_alfred_sends_it_to_the_clipboard(self):
        self.connected()
        rows = self.rows("contexts", "") + self.rows("contexts", "2/") + self.rows("tabs", "login")
        for row in rows:
            copied = row.get("mods", {}).get("cmd")
            if copied:
                self.assertNotIn("\t", copied["arg"], f"{row['title']}: ⌘ would copy an action, not run it")
            ran = row.get("mods", {}).get("alt")
            if ran:
                self.assertIn(ran["arg"].split("\t")[0], {"open", "close", "focus", "note"}, row["title"])

    def test_contexts_include_parked_ones_that_open_on_return(self):
        self.connected()
        rows = self.rows("contexts", "")
        self.assertEqual([row["title"] for row in rows], ["Admin", "PR reviews", "Trip"])
        _, reviews, trip = rows
        self.assertEqual((reviews["valid"], reviews["autocomplete"]), (False, "2/"))
        self.assertEqual(reviews["mods"]["alt"]["arg"], "open\tc9")
        self.assertIn("⌥Return to switch", reviews["subtitle"])
        self.assertEqual((trip["valid"], trip["arg"], trip["autocomplete"]), (True, "open\tc2", "3/"))
        self.assertIn("Parked", trip["subtitle"])
        self.assertEqual([row["title"] for row in self.rows("contexts", "tri")], ["Trip"])
        browse = self.rows("contexts", "2/")
        self.assertEqual([row["title"] for row in browse], ["Fix login", "↳ Diff"])
        self.assertEqual([row["title"] for row in self.rows("contexts", "2/ diff")], ["↳ Diff"])
        self.assertEqual(self.alfred("run", "open\tc2")["alfredworkflow"]["variables"]["ct_output"], "none")

    def test_parked_contexts_are_hidden_without_the_scope(self):
        firefox = self.firefox()
        self.paired(firefox, "alfred", parked=False)
        self.assertEqual([row["title"] for row in self.rows("contexts", "")], ["Admin", "PR reviews"])

    def test_tab_actions_for_a_read_only_client_ask_for_write_access(self):
        firefox = self.connected()
        rows = self.rows("tabs", "@c9/t2 ")
        titles = [row["title"] for row in rows]
        self.assertEqual(titles, ["Switch to tab", "Close tab", "Move to…", "Edit note…", "More info", "Copy URL"])
        self.assertEqual(rows[1]["arg"], "pair-write")
        self.assertEqual(rows[2]["autocomplete"], "@c9/t2 move ")
        self.assertEqual(rows[3]["autocomplete"], "@c9/t2 note check the login tests")
        self.assertEqual(self.rows("tab-actions", "c9", "t2"), rows)
        token = self.token_file("alfred").read_text()
        output = self.alfred("run", "pair-write")["alfredworkflow"]
        self.assertEqual(output["variables"]["ct_output"], "largetype")
        self.assertTrue(firefox.requests[-1]["request"]["params"]["write"])
        self.assertEqual(self.token_file("alfred").read_text(), token, "Alfred keeps reading until Firefox approves")
        [code] = [client["code"] for client in firefox.clients.values() if client["state"] == "pending"]
        waiting = self.rows("tabs", "@c9/t2 ")[1]
        self.assertEqual((waiting["title"], waiting["valid"]), (f"Waiting for approval in Firefox: code {code}", False))
        firefox.approve_client("Alfred")
        self.assertEqual(self.rows("tabs", "@c9/t2 ")[1]["arg"], "close\tc9\tt2")

    def test_tab_actions_move_note_and_info(self):
        self.connected(write=True)
        actions = self.rows("tabs", "@c9/t1 ")
        self.assertEqual(actions[1]["arg"], "close\tc9\tt1")
        self.assertEqual(actions[3]["title"], "Add note…")
        moves = self.rows("tabs", "@c9/t1 move")
        self.assertEqual([row["title"] for row in moves], ["Move to “Admin”", "Move to “Trip”"])
        self.assertEqual(moves[0]["arg"], "move\tc9\tt1\tc3")
        [note] = self.rows("contexts", "@c9/t1 note read\tlater")
        self.assertEqual((note["title"], note["arg"]), ("Set the note to “read later”", "note\tc9\tt1\tread later"))
        self.assertEqual(self.rows("tabs", "@c9/t1 note")[0]["title"], "Type the note")
        self.assertEqual(self.rows("tabs", "@c9/t2 note ")[0]["arg"], "note\tc9\tt2\t")
        info = self.rows("tabs", "@c9/t2 info")
        labels = [row["subtitle"].split(" · ")[0] for row in info]
        self.assertEqual(labels, ["Title", "URL", "Context", "Under", "Note", "Ids"])
        self.assertEqual(info[3]["title"], "Fix login")
        opened = self.rows("tabs", "@c9/t1 info")[4]
        self.assertTrue(opened["title"].startswith("2025-12-1"), opened)
        self.assertEqual(self.rows("tabs", "@c9/gone ")[0]["title"], "This tab is gone")


class PairingCommandTests(BridgeTestCase):
    """What the workflow runs, with Alfred's PATH, in folders that no terminal needs to have on its PATH."""

    # macOS shows a few short lines; the longest path here is a home folder with a long name.
    NOTIFICATION = 180

    def workflow(self, binary: Path, *args: str) -> Any:
        env = bridge_env(self.root, CONTEXT_TREE_BIN=str(binary), PATH="/usr/bin:/bin:/usr/sbin:/sbin")
        script = ["/bin/sh", str(WORKFLOW / "context-tree.sh"), *args]
        return json.loads(subprocess.run(script, capture_output=True, text=True, env=env, check=True).stdout)

    def test_the_not_paired_notification_fits_and_names_one_command_that_works(self):
        firefox = self.firefox()
        for folder in ("home/.local/bin", "home/my tools", "it's here"):
            binary = self.root / folder / "context-tree"
            binary.parent.mkdir(parents=True)
            shutil.copy2(BIN, binary)
            for state in ("never paired", "revoked"):
                with self.subTest(folder=folder, state=state):
                    self.token_file("alfred").unlink(missing_ok=True)
                    if state == "revoked":
                        firefox.store_token("alfred", "b" * 64)
                    output = self.workflow(binary, "run", "close\tc9\tt2")["alfredworkflow"]
                    self.assertEqual(output["variables"], {"ct_output": "notify"})
                    self.assertLessEqual(len(output["arg"]), self.NOTIFICATION, output["arg"])
                    self.assertEqual(output["arg"].count("context-tree"), 1, output["arg"])
                    said, command = output["arg"].split("run: ")
                    self.assertEqual(said, "Alfred is not paired. In a terminal, ")
                    [row] = self.workflow(binary, "tabs", "fix")["items"]
                    self.assertEqual(row["text"], {"copy": command, "largetype": command})
                    self.assertTrue(row["subtitle"].endswith(command), row["subtitle"])

                    pasted = subprocess.run(
                        ["sh", "-c", f"{command} --no-wait"],
                        capture_output=True,
                        text=True,
                        env=bridge_env(self.root, PATH="/usr/bin:/bin"),
                        timeout=30,
                    )
                    self.assertEqual(pasted.returncode, 0, pasted.stderr)
                    self.assertIn("Pairing code: ", pasted.stdout)
                    pending = self.workflow(binary, "run", "close\tc9\tt2")["alfredworkflow"]["arg"]
                    self.assertRegex(pending, r"^Alfred waits for approval in Firefox: code [0-9a-f-]+$")
                    firefox.approve_client("Alfred")
                    self.assertEqual(self.workflow(binary, "tabs", "fix")["items"][0]["title"], "Fix login")

    def test_the_not_connected_notification_fits_and_names_one_command_that_works(self):
        for folder in ("home/.local/bin", "home/my tools", "it's here"):
            binary = self.root / folder / "context-tree"
            binary.parent.mkdir(parents=True)
            shutil.copy2(BIN, binary)
        reason = "The host cannot use its folder. " * 20
        for state in ("never started", "stopped"):
            if state == "stopped":
                (self.root / "api.status").write_text(json.dumps({"ok": False, "message": reason, "at": 0}))
            for folder in ("home/.local/bin", "home/my tools", "it's here"):
                with self.subTest(folder=folder, state=state):
                    output = self.workflow(self.root / folder / "context-tree", "run", "open\tc9")["alfredworkflow"]
                    self.assertEqual(output["variables"], {"ct_output": "notify"})
                    self.assertLessEqual(len(output["arg"]), self.NOTIFICATION, output["arg"])
                    said, command = output["arg"].split("run: ")
                    self.assertEqual(said, "Context Tree is not connected. Start your browser, or in a terminal, ")
                    self.assertEqual(command.count("context-tree"), 1, command)
                    pasted = subprocess.run(
                        ["sh", "-c", command],
                        capture_output=True,
                        text=True,
                        env=bridge_env(self.root, PATH="/usr/bin:/bin"),
                        timeout=30,
                    )
                    self.assertEqual(pasted.stderr, "")
                    self.assertIn("No host is running.", pasted.stdout)
                    self.assertEqual(reason.strip() in pasted.stdout, state == "stopped", pasted.stdout)

    def test_a_slow_browser_is_not_called_unconnected(self):
        firefox = self.firefox(env=bridge_env(self.root, CONTEXT_TREE_TIMEOUT_MS="1000"))
        self.paired(firefox, "alfred")
        firefox.handler = lambda ticket, request: None
        output = self.workflow(BIN, "run", "open\tc9")["alfredworkflow"]
        self.assertRegex(output["arg"], r"^\S+( \S+)? did not answer within \d+ seconds\.$")

    def test_a_refusal_is_not_called_unpaired_when_the_status_cannot_be_read(self):
        firefox = self.firefox()
        self.paired(firefox, "alfred")

        def handler(ticket: str, req: dict[str, Any]) -> None:
            refused = req["method"] == "context.open"
            error = {
                "code": "forbidden" if refused else "unavailable",
                "message": "Not in what Alfred may read." if refused else "Firefox did not answer.",
                "retryable": not refused,
            }
            firefox.respond(ticket, {"id": req["id"], "ok": False, "error": error})

        firefox.handler = handler
        output = self.workflow(BIN, "run", "open\tc9")["alfredworkflow"]
        self.assertEqual(output["arg"], "Not in what Alfred may read.")


class RunTests(BridgeTestCase):
    def run_action(self, arg: str) -> dict[str, Any]:
        result = self.cli("alfred", "run", arg)
        self.assertEqual(result.returncode, 0, result.stderr)
        output: dict[str, Any] = json.loads(result.stdout)["alfredworkflow"]
        return output

    def test_focus_and_a_closed_tab(self):
        firefox = self.firefox()
        self.paired(firefox, "alfred")
        self.assertEqual(
            self.run_action("focus\tc9\tt1\thttps://example.com/pull/12")["variables"]["ct_output"], "none"
        )
        self.assertEqual(firefox.requests[-1]["request"]["params"], {"context": "c9", "tabId": "t1"})
        gone = self.run_action("focus\tc9\tt7\thttps://example.com/gone")
        self.assertIn("URL opened", gone["arg"])

    def test_writes_go_through_action_submit_with_a_reason(self):
        firefox = self.firefox()
        firefox.auto_approve = True
        self.paired(firefox, "alfred", write=True)
        done = self.run_action("close\tc9\tt2")
        self.assertEqual(done["variables"]["ct_output"], "notify")
        self.assertEqual(done["arg"], "Done. Closed 1 tab in “PR reviews” (auto-approved).")
        params = firefox.requests[-1]["request"]["params"]
        self.assertEqual(params["operations"], [{"type": "close", "context": "c9", "tabIds": ["t2"]}])
        self.assertEqual(
            (params["reason"], params["wait"], params["waitMs"]), ("Close a tab from Alfred", "approval", 3000)
        )
        moved = self.run_action("move\tc9\tt1\tc3")
        self.assertIn("Moved 1 tab from “PR reviews” to “Admin”", moved["arg"])
        self.assertTrue(firefox.requests[-1]["request"]["params"]["operations"][0]["includeDescendants"])

    def test_a_change_that_needs_approval_shows_the_code_in_large_type(self):
        firefox = self.firefox()
        self.paired(firefox, "alfred", write=True)
        output = self.run_action("note\tc9\tt1\tread later")
        action = next(iter(firefox.actions.values()))
        self.assertEqual(output["variables"]["ct_output"], "largetype")
        self.assertIn(action.code, output["arg"])
        self.assertEqual(action.params["operations"][0]["note"], "read later")

    def test_a_read_only_client_is_told_how_to_allow_changes(self):
        firefox = self.firefox()
        self.paired(firefox, "alfred", write=False)
        output = self.run_action("close\tc9\tt2")
        self.assertEqual(output["variables"]["ct_output"], "notify")
        self.assertIn("may only read", output["arg"])
        self.assertIn("write action", output["arg"])


if __name__ == "__main__":
    unittest.main()
