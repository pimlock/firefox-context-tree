"""`context-tree mcp`: a stdio MCP server whose tools call the host with the client's own token."""

import hashlib
import json
import subprocess
import threading
from typing import Any

from bridge_fixture import BIN, CHROME_ORIGIN, WAIT, BridgeTestCase, bridge_env, read_exact

TOOLS = {
    "get_status": (True, False),
    "list_contexts": (True, False),
    "get_context": (True, False),
    "search_tabs": (True, False),
    "apply_changes": (False, True),
    "wait_for_action": (True, False),
    "get_action": (True, False),
    "cancel_action": (False, False),
    "focus_tab": (False, False),
    "open_context": (False, False),
}


class Mcp:
    def __init__(self, case: BridgeTestCase, client: str | None = None) -> None:
        self.process = subprocess.Popen(
            [str(BIN), "mcp", *(["--client", client] if client else [])],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=bridge_env(case.root),
        )
        case.addCleanup(self.stop)
        self.next_id = 0
        self.buffer = b""

    def stop(self) -> None:
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait(WAIT)
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            if stream:
                stream.close()

    def send(self, message: dict[str, Any]) -> None:
        assert self.process.stdin
        self.process.stdin.write(json.dumps(message).encode() + b"\n")
        self.process.stdin.flush()

    def read(self) -> dict[str, Any]:
        assert self.process.stdout
        while b"\n" not in self.buffer:
            chunk = read_exact(self.process.stdout, 1)
            if not chunk:
                raise AssertionError("the MCP server closed stdout")
            self.buffer += chunk
        line, self.buffer = self.buffer.split(b"\n", 1)
        message: dict[str, Any] = json.loads(line)
        return message

    def request(self, method: str, params: dict[str, Any] | None = None) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """Returns the result and the notifications that arrived before it."""
        self.next_id += 1
        self.send({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params or {}})
        notifications: list[dict[str, Any]] = []
        while True:
            message = self.read()
            if message.get("id") == self.next_id:
                if "error" in message:
                    raise AssertionError(message["error"])
                return message["result"], notifications
            notifications.append(message)

    def initialize(self) -> dict[str, Any]:
        result, _ = self.request(
            "initialize",
            {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}},
        )
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        return result

    def call(
        self, name: str, arguments: dict[str, Any], progress: str | None = None
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        params: dict[str, Any] = {"name": name, "arguments": arguments}
        if progress:
            params["_meta"] = {"progressToken": progress}
        return self.request("tools/call", params)


def text(result: dict[str, Any]) -> str:
    return "".join(block["text"] for block in result["content"])


class McpTests(BridgeTestCase):
    def setUp(self) -> None:
        super().setUp()
        if (
            b"no MCP server"
            in subprocess.run([str(BIN), "mcp", "--client", "x"], capture_output=True, input=b"").stderr
        ):
            self.skipTest("this build has no MCP server")

    def test_initialize_lists_every_tool_with_hints_and_schemas_from_the_api(self):
        mcp = Mcp(self, "claude-code")
        info = mcp.initialize()
        self.assertEqual(info["serverInfo"]["name"], "context-tree")
        self.assertIn("untrusted", info["instructions"])
        self.assertIn("approved by the user in the browser", info["instructions"])
        tools, _ = mcp.request("tools/list")
        hints = {
            tool["name"]: (tool["annotations"]["readOnlyHint"], tool["annotations"]["destructiveHint"])
            for tool in tools["tools"]
        }
        self.assertEqual(hints, TOOLS)
        apply = next(tool for tool in tools["tools"] if tool["name"] == "apply_changes")
        schema = apply["inputSchema"]
        self.assertEqual(schema["required"], ["operations", "reason"])
        self.assertEqual(
            [branch["properties"]["type"]["const"] for branch in schema["properties"]["operations"]["items"]["oneOf"]],
            ["move", "close", "note", "reparent", "archive"],
        )
        self.assertNotIn("$ref", json.dumps(tools))

    def test_tools_read_with_the_client_token_and_report_missing_pairing(self):
        firefox = self.firefox()
        mcp = Mcp(self, "claude-code")
        mcp.initialize()
        result, _ = mcp.call("list_contexts", {})
        self.assertTrue(result["isError"])
        self.assertIn("context-tree pair claude-code --write", text(result))
        token = self.paired(firefox, "claude-code", write=True)
        result, _ = mcp.call("search_tabs", {"query": "login"})
        self.assertFalse(result.get("isError"))
        self.assertEqual(json.loads(text(result))["tabs"][0]["tab"]["id"], "t1")
        self.assertEqual(firefox.requests[-1]["request"]["auth"], token)
        status, _ = mcp.call("get_status", {})
        self.assertIn("Connected to Context Tree 1.4.0", text(status))
        self.assertIn("may propose changes", text(status))

    def test_notes_come_back_whole_so_an_agent_can_edit_and_write_them_back(self):
        firefox = self.firefox()
        note = "Plan:\n\t- step one\n" + "long line " * 900 + "\u202eend"
        firefox.contexts[0]["tabs"][1]["note"] = note
        mcp = Mcp(self, "claude-code")
        mcp.initialize()
        self.paired(firefox, "claude-code")
        result, _ = mcp.call("get_context", {"context": "c9"})
        [_, diff] = json.loads(text(result))["tabs"]
        self.assertEqual(diff["note"], note.replace("\u202e", ""))

    def test_agents_read_which_tabs_are_pinned_and_which_pages_failed_to_load(self):
        firefox = self.firefox()
        firefox.contexts[0]["tabs"][0].update(failed=True, pinned=True)
        mcp = Mcp(self, "claude-code")
        mcp.initialize()
        self.paired(firefox, "claude-code")
        result, _ = mcp.call("get_context", {"context": "c9"})
        tabs = json.loads(text(result))["tabs"]
        self.assertIs(tabs[0]["failed"], True)
        self.assertIs(tabs[0]["pinned"], True)
        self.assertNotIn("failed", tabs[1])

    def test_apply_changes_auto_approved_needs_no_further_call(self):
        firefox = self.firefox()
        firefox.auto_approve = True
        self.paired(firefox, write=True)
        mcp = Mcp(self)
        mcp.initialize()
        operations = [{"type": "close", "context": "PR reviews", "tabIds": ["t1", "t2"]}]
        result, _ = mcp.call("apply_changes", {"operations": operations, "reason": "Close merged PRs"})
        self.assertTrue(
            text(result).startswith("Done. Closed 2 tabs in “PR reviews” (auto-approved). No further call needed.")
        )
        params = firefox.requests[-1]["request"]["params"]
        self.assertRegex(params["idempotencyKey"], r"^[0-9a-f]{32}$")
        self.assertEqual((params["reason"], params["wait"], params["waitMs"]), ("Close merged PRs", "approval", 60000))

    def test_apply_changes_waiting_for_approval_sends_the_code_as_progress(self):
        firefox = self.firefox()
        self.paired(firefox, write=True)
        mcp = Mcp(self)
        mcp.initialize()
        operations = [{"type": "note", "context": "c9", "tabId": "t1", "note": "merged"}]
        result, notes = mcp.call("apply_changes", {"operations": operations, "reason": "Mark", "wait_seconds": 1}, "p1")
        action = next(iter(firefox.actions.values()))
        self.assertEqual(
            text(result).splitlines()[0],
            f"Not applied yet. Ask the user to approve code {action.code} in Firefox, then call wait_for_action "
            f'with action_id "{action.id}". Do not resubmit.',
        )
        progress = [note["params"] for note in notes if note["method"] == "notifications/progress"]
        self.assertEqual(progress[0]["progressToken"], "p1")
        self.assertEqual(progress[0]["message"], f"Waiting for approval in Firefox, code {action.code}")

        def approve_after_progress():
            firefox.wait_for_progress(2)
            firefox.approve_action(action.id)

        threading.Thread(target=approve_after_progress, daemon=True).start()
        result, notes = mcp.call("wait_for_action", {"action_id": action.id, "wait_seconds": 5}, "p2")
        self.assertTrue(text(result).startswith("Done. Set the note on 1 tab in “PR reviews”. No further call needed."))
        self.assertEqual(firefox.requests[-1]["request"]["params"], {"actionId": action.id, "waitMs": 5000})
        self.assertTrue(any(note["method"] == "notifications/progress" for note in notes))

    def test_texts_name_the_browser_that_runs(self):
        chrome = self.firefox(CHROME_ORIGIN)
        mcp = Mcp(self)
        texts = [json.dumps(mcp.initialize()), json.dumps(mcp.request("tools/list")[0])]

        def call(name: str, arguments: dict[str, Any], progress: str | None = None) -> str:
            result, notes = mcp.call(name, arguments, progress)
            texts.append(text(result) + json.dumps(notes))
            return texts[-1]

        call("list_contexts", {})
        token = self.paired(chrome, write=True)
        digest = hashlib.sha256(token.encode()).hexdigest()
        chrome.clients[digest].update(state="pending", code="1234-abcd")
        self.assertIn("approve code 1234-abcd in a Chromium-based browser", call("get_status", {}))
        chrome.clients[digest].update(state="paired")
        self.assertIn("in a Chromium-based browser (protocol 3)", call("get_status", {}))
        operations = [{"type": "note", "context": "c9", "tabId": "t1", "note": "merged"}]
        waiting = call("apply_changes", {"operations": operations, "reason": "Mark", "wait_seconds": 1}, "p1")
        self.assertIn("Waiting for approval in a Chromium-based browser, code", waiting)
        self.assertIn("Switched a Chromium-based browser", call("focus_tab", {"context": "c9", "tab_id": "t1"}))
        for shown in texts:
            self.assertNotIn("Firefox", shown)

    def test_bad_wait_seconds_and_read_only_clients_get_error_results(self):
        firefox = self.firefox()
        self.paired(firefox, write=False)
        mcp = Mcp(self)
        mcp.initialize()
        operations = [{"type": "close", "context": "c9", "all": True}]
        result, _ = mcp.call("apply_changes", {"operations": operations, "reason": "x", "wait_seconds": 999})
        self.assertTrue(result["isError"])
        self.assertIn("wait_seconds", text(result))
        result, _ = mcp.call("apply_changes", {"operations": operations, "reason": "x"})
        self.assertTrue(result["isError"])
        self.assertIn("may only read", text(result))
