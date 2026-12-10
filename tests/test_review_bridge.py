import hashlib
import json
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import bridge
from bridge import READ_ONLY_ERROR, RequestHandler, validate_review_request


class ReviewRequestTests(unittest.TestCase):
    def test_action_envelopes_allow_only_proposals_receipts_and_execution(self):
        operations = [{"type": "move", "source": "Hosting and previews", "destination": "Documentation", "all": True}]
        validate_review_request({"v": 2, "method": "action.prepare", "digest": "a" * 64, "operations": operations})
        validate_review_request(
            {"v": 2, "method": "action.prepare", "digest": "a" * 64, "operations": operations, "windowToken": "b" * 64}
        )
        for method in ("action.status", "action.execute"):
            validate_review_request({"v": 2, "method": method, "id": "a" * 32, "token": "b" * 64})
        for request in (
            {"v": 2, "method": "action.approve", "id": "a" * 32, "token": "b" * 64},
            {"v": 2, "method": "action.execute", "id": "a" * 32, "token": "b" * 64, "operations": operations},
            {"v": 2, "method": "action.prepare", "digest": "a" * 64, "operations": []},
            {"v": 2, "method": "action.prepare", "digest": "a" * 64, "operations": operations * 101},
            {"v": 2, "method": "action.execute", "id": "../review", "token": "b" * 64},
            {"v": 2, "method": "action.execute", "id": "a" * 32, "token": True},
            {"v": 2, "method": "action.approve-window", "token": "a" * 64},
            {"v": 2, "method": "action.prepare", "digest": "a" * 64, "operations": operations, "windowToken": True},
        ):
            with self.subTest(request=request), self.assertRaises(ValueError):
                validate_review_request(request)

    def test_focus_requests_need_a_token_and_plain_ids(self):
        validate_review_request(
            {"v": 2, "method": "review.focus", "token": "a" * 64, "contextId": "705cea95-58be", "tabId": "t1"}
        )
        for request in (
            {"v": 2, "method": "review.focus", "token": "a" * 64, "contextId": "c"},
            {"v": 2, "method": "review.focus", "token": "x", "contextId": "c", "tabId": "t"},
            {"v": 2, "method": "review.focus", "token": "a" * 64, "contextId": "../c", "tabId": "t"},
            {"v": 2, "method": "review.focus", "token": "a" * 64, "contextId": "c", "tabId": 4},
            {"v": 2, "method": "review.focus", "token": "a" * 64, "contextId": "c", "tabId": "t", "url": "x"},
        ):
            with self.subTest(request=request), self.assertRaises(ValueError):
                validate_review_request(request)

    def test_proposal_keeps_credential_private_and_prints_no_token(self):
        request_id = "a" * 32
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            root.chmod(0o700)
            plan = root / "plan.json"
            plan.write_text(json.dumps([{"type": "close", "context": "Work", "tabIds": ["tab"]}]))
            response = {"ok": True, "result": {"id": request_id, "code": "comparison"}}
            with (
                patch.object(bridge, "SOCKET", root / "api.sock"),
                patch.object(bridge, "request_review", return_value=response) as request,
                patch("builtins.print") as output,
            ):
                self.assertEqual(bridge.propose_actions(plan), 0)
                credential = root / f"action-{request_id}.token"
                token = credential.read_text().strip()
                self.assertEqual(len(token), 64)
                self.assertEqual(credential.stat().st_mode & 0o777, 0o600)
                self.assertEqual(request.call_args.args[0]["digest"], hashlib.sha256(token.encode()).hexdigest())
                self.assertNotIn(token, str(output.call_args_list))
                self.assertEqual(bridge.load_review_token(credential), token)

    def test_credentials_reject_symlinks_public_files_and_path_traversal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            token = root / "credential"
            token.write_text("a" * 64 + "\n")
            token.chmod(0o644)
            with self.assertRaises(ValueError):
                bridge.load_review_token(token)
            token.chmod(0o600)
            link = root / "link"
            link.symlink_to(token)
            with self.assertRaises(OSError):
                bridge.load_review_token(link)
            with self.assertRaises(ValueError):
                bridge.action_credential_path("../review")

    def test_cli_caches_window_credential_then_sends_it_only_when_preparing(self):
        request_id = "a" * 32
        first_token = "b" * 64
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            root.chmod(0o700)
            credential = root / f"action-{request_id}.token"
            credential.write_text(first_token + "\n")
            credential.chmod(0o600)
            receipt = {
                "ok": True,
                "result": {
                    "id": request_id,
                    "state": "succeeded",
                    "approvalWindow": {"id": "window", "expiresAt": 9999999999999},
                },
            }
            with (
                patch.object(bridge, "SOCKET", root / "api.sock"),
                patch.object(bridge, "request_review", return_value=receipt) as request,
                patch("builtins.print") as output,
            ):
                self.assertEqual(bridge.run_action_command("action.execute", request_id), 0)
                self.assertEqual(request.call_args.args[0]["token"], first_token)
                self.assertNotIn("windowToken", request.call_args.args[0])
                self.assertNotIn(first_token, str(output.call_args_list))
            window = root / "action-window.token"
            self.assertEqual(window.read_text().strip(), first_token)
            self.assertEqual(window.stat().st_mode & 0o777, 0o600)
            plan = root / "plan.json"
            plan.write_text(json.dumps([{"type": "close", "context": "Work", "tabIds": ["tab"]}]))
            response = {"ok": True, "result": {"id": "c" * 32, "state": "approved"}}
            with (
                patch.object(bridge, "SOCKET", root / "api.sock"),
                patch.object(bridge, "request_review", return_value=response) as request,
                patch("builtins.print"),
            ):
                self.assertEqual(bridge.propose_actions(plan), 0)
                self.assertEqual(request.call_args.args[0]["windowToken"], first_token)
                fresh = root / ("action-" + "c" * 32 + ".token")
                self.assertNotEqual(fresh.read_text().strip(), first_token)

    def test_review_messages_have_exact_fields(self):
        validate_review_request({"v": 2, "method": "review.pair", "digest": "a" * 64})
        validate_review_request({"v": 2, "method": "review.tabs", "token": "b" * 64})
        for request in (
            {"v": 2, "method": "review.tabs", "token": "short"},
            {"v": 2, "method": "review.tabs", "token": "b" * 64, "params": {"all": True}},
            {"v": 2, "method": "review.tabs", "token": "b" * 64, "includeNotes": True},
            {"v": 2, "method": "review.tabs", "token": "b" * 64, "includeSaved": True},
            {"v": 2, "method": "review.pair", "digest": "a" * 64, "contextIds": ["all"]},
        ):
            with self.subTest(request=request), self.assertRaisesRegex(ValueError, "Invalid review request"):
                validate_review_request(request)

    def test_window_cache_failure_does_not_hide_a_successful_execution_receipt(self):
        request_id = "a" * 32
        receipt = {"ok": True, "result": {"state": "succeeded", "approvalWindow": {"id": "window"}}}
        with (
            patch.object(bridge, "load_review_token", return_value="b" * 64),
            patch.object(bridge, "request_review", return_value=receipt),
            patch.object(bridge, "private_directory", side_effect=OSError("disk unavailable")),
            patch("builtins.print") as output,
        ):
            self.assertEqual(bridge.run_action_command("action.execute", request_id), 0)
            self.assertIn('"succeeded"', output.call_args_list[0].args[0])
            self.assertIn("could not be cached", output.call_args_list[1].args[0])

    def test_all_client_window_needs_no_cached_window_credential(self):
        receipt = {
            "ok": True,
            "result": {"state": "succeeded", "approvalWindow": {"id": "window", "scope": "all-clients"}},
        }
        with (
            patch.object(bridge, "load_review_token", return_value="b" * 64),
            patch.object(bridge, "request_review", return_value=receipt),
            patch.object(bridge, "private_directory") as private,
            patch("builtins.print"),
        ):
            self.assertEqual(bridge.run_action_command("action.execute", "a" * 32), 0)
            private.assert_not_called()

    def test_raw_legacy_and_write_requests_never_reach_native_port(self):
        for request in (
            {"v": 2, "method": {"action": "execute"}},
            {"v": 1, "method": "tree.get", "params": {"windowId": 1}},
            {"v": 2, "method": "context.get", "token": "b" * 64},
            {"v": 2, "method": "tab.close", "token": "b" * 64},
            {"v": 2, "method": "reviewSettings", "token": "b" * 64},
            {"v": 2, "method": "action.set-policy", "enabled": True},
        ):
            with self.subTest(request=request):
                handler = object.__new__(RequestHandler)
                handler.rfile = BytesIO(json.dumps(request).encode() + b"\n")
                handler.wfile = BytesIO()
                handler.handle()
                self.assertEqual(json.loads(handler.wfile.getvalue()), {"ok": False, "error": READ_ONLY_ERROR})

    def test_non_json_numbers_never_reach_native_port(self):
        for constant in ("NaN", "Infinity", "-Infinity"):
            with self.subTest(constant=constant):
                handler = object.__new__(RequestHandler)
                line = '{"v":2,"method":"action.prepare","digest":"' + "a" * 64 + '","operations":[' + constant + "]}\n"
                handler.rfile = BytesIO(line.encode())
                handler.wfile = BytesIO()
                with patch("sys.stdout") as stdout:
                    handler.handle()
                stdout.buffer.write.assert_not_called()
                self.assertFalse(json.loads(handler.wfile.getvalue())["ok"])
