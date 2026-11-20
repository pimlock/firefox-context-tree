import json
from pathlib import Path
import tempfile
import unittest
from io import BytesIO
from unittest.mock import patch

import bridge
from bridge import READ_ONLY_ERROR, RequestHandler, validate_review_request


class ReviewRequestTests(unittest.TestCase):
    def test_action_envelopes_allow_only_proposals_receipts_and_execution(self):
        operations = [{"type": "move", "source": "Hosting and previews", "destination": "Documentation", "all": True}]
        validate_review_request({"v": 2, "method": "action.prepare", "digest": "a" * 64, "operations": operations})
        for method in ("action.status", "action.execute"):
            validate_review_request({"v": 2, "method": method, "id": "a" * 32, "token": "b" * 64})
        for request in (
            {"v": 2, "method": "action.approve", "id": "a" * 32, "token": "b" * 64},
            {"v": 2, "method": "action.execute", "id": "a" * 32, "token": "b" * 64, "operations": operations},
            {"v": 2, "method": "action.prepare", "digest": "a" * 64, "operations": []},
            {"v": 2, "method": "action.prepare", "digest": "a" * 64, "operations": operations * 101},
            {"v": 2, "method": "action.execute", "id": "../review", "token": "b" * 64},
            {"v": 2, "method": "action.execute", "id": "a" * 32, "token": True},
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
            with patch.object(bridge, "SOCKET", root / "api.sock"), patch.object(bridge, "request_review", return_value=response) as request, patch("builtins.print") as output:
                self.assertEqual(bridge.propose_actions(plan), 0)
                credential = root / f"action-{request_id}.token"
                token = credential.read_text().strip()
                self.assertEqual(len(token), 64)
                self.assertEqual(credential.stat().st_mode & 0o777, 0o600)
                self.assertEqual(request.call_args.args[0]["digest"], bridge.hashlib.sha256(token.encode()).hexdigest())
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

    def test_review_messages_have_exact_fields(self):
        validate_review_request({"v": 2, "method": "review.pair", "digest": "a" * 64})
        validate_review_request({"v": 2, "method": "review.tabs", "token": "b" * 64})
        for request in (
            {"v": 2, "method": "review.tabs", "token": "short"},
            {"v": 2, "method": "review.tabs", "token": "b" * 64, "params": {"all": True}},
            {"v": 2, "method": "review.pair", "digest": "a" * 64, "contextIds": ["all"]},
        ):
            with self.subTest(request=request), self.assertRaisesRegex(ValueError, "Invalid review request"):
                validate_review_request(request)

    def test_raw_legacy_and_write_requests_never_reach_native_port(self):
        for request in (
            {"v": 2, "method": {"action": "execute"}},
            {"v": 1, "method": "tree.get", "params": {"windowId": 1}},
            {"v": 2, "method": "context.get", "token": "b" * 64},
            {"v": 2, "method": "tab.close", "token": "b" * 64},
            {"v": 2, "method": "reviewSettings", "token": "b" * 64},
        ):
            with self.subTest(request=request):
                handler = object.__new__(RequestHandler)
                handler.rfile = BytesIO(json.dumps(request).encode() + b"\n")
                handler.wfile = BytesIO()
                handler.handle()
                self.assertEqual(json.loads(handler.wfile.getvalue()), {"ok": False, "error": READ_ONLY_ERROR})
