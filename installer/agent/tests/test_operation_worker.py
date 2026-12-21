import sys
import tempfile
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from operation_store import OperationStore, manifest_digest
from operation_worker import OperationWorker
from preflight_wrapper import build_target_preflight_handler


def _manifest():
    now = datetime.now(timezone.utc)
    return {
        "protocolVersion": 2,
        "issuer": "proxui",
        "audience": "proxmox-lab-agent",
        "operationId": str(uuid.uuid4()),
        "stepId": str(uuid.uuid4()),
        "planId": "a" * 24,
        "planDigest": "b" * 64,
        "serviceId": "swag",
        "operation": "install",
        "target": {
            "serverId": "c" * 24,
            "guestType": "ct",
            "guestId": 101,
            "instanceId": "swag-main",
        },
        "parameters": {},
        "issuedAt": now.isoformat(),
        "expiresAt": (now + timedelta(minutes=5)).isoformat(),
        "nonce": str(uuid.uuid4()),
        "keyId": "proxui-test-2026",
        "signature": "A" * 88,
    }


def _receipt(effect="verified", code="postconditions_verified"):
    return {
        "effectState": effect,
        "receiptCode": code,
        "observedAt": datetime.now(timezone.utc).isoformat(),
    }


class OperationWorkerTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.store = OperationStore(Path(self.directory.name) / "operations.sqlite3")
        self.manifest = _manifest()
        self.store.accept(self.manifest, manifest_digest(self.manifest))
        self.store.queue(self.manifest["operationId"])

    def tearDown(self):
        self.directory.cleanup()

    def _run_until_terminal(self, worker, operation_id, expected):
        worker.start()
        try:
            deadline = time.monotonic() + 2
            while time.monotonic() < deadline:
                current = self.store.get(operation_id)
                if current and current["status"] in expected:
                    return current
                time.sleep(0.01)
            self.fail("worker_did_not_finish")
        finally:
            worker.stop()
            worker.join(timeout=2)

    def test_missing_wrapper_fails_before_any_effect(self):
        worker = OperationWorker(self.store, handlers={}, poll_interval=0.01)
        current = self._run_until_terminal(
            worker, self.manifest["operationId"], {"failed"},
        )
        self.assertEqual(current["status"], "failed")
        self.assertEqual(current["receipt"]["effectState"], "not_started")
        self.assertEqual(current["receipt"]["receiptCode"], "wrapper_not_registered")
        self.assertEqual(current["error"], "precondition_failed")

    def test_registered_fixed_handler_can_complete_with_verified_receipt(self):
        calls = []

        def handler(manifest, cancel_requested):
            calls.append(manifest["serviceId"])
            self.assertFalse(cancel_requested())
            return {"outcome": "succeeded", "receipt": _receipt()}

        worker = OperationWorker(
            self.store, handlers={("swag", "install"): handler}, poll_interval=0.01,
        )
        current = self._run_until_terminal(
            worker, self.manifest["operationId"], {"succeeded"},
        )
        self.assertEqual(calls, ["swag"])
        self.assertEqual(current["status"], "succeeded")

    def test_handler_exception_requires_reconciliation_not_retry(self):
        calls = []

        def handler(manifest, cancel_requested):
            calls.append(manifest["operationId"])
            raise RuntimeError("sensitive exception detail")

        worker = OperationWorker(
            self.store, handlers={("swag", "install"): handler}, poll_interval=0.01,
        )
        current = self._run_until_terminal(
            worker, self.manifest["operationId"], {"reconciliation_required"},
        )
        self.assertEqual(len(calls), 1)
        self.assertEqual(current["status"], "reconciliation_required")
        self.assertEqual(current["receipt"]["effectState"], "unknown")
        self.assertNotIn("sensitive", str(current))

    def test_handler_can_observe_cooperative_cancel_request(self):
        def handler(manifest, cancel_requested):
            self.store.request_cancel(manifest["operationId"])
            self.assertTrue(cancel_requested())
            return {
                "outcome": "cancelled",
                "receipt": _receipt("not_started", "cancelled_at_safe_point"),
            }

        worker = OperationWorker(
            self.store, handlers={("swag", "install"): handler}, poll_interval=0.01,
        )
        current = self._run_until_terminal(
            worker, self.manifest["operationId"], {"cancelled"},
        )
        self.assertEqual(current["status"], "cancelled")

    def test_invalid_handler_result_becomes_reconciliation_required(self):
        def handler(manifest, cancel_requested):
            return {"outcome": "succeeded", "receipt": {"effectState": "unknown"}}

        worker = OperationWorker(
            self.store, handlers={("swag", "install"): handler}, poll_interval=0.01,
        )
        current = self._run_until_terminal(
            worker, self.manifest["operationId"], {"reconciliation_required"},
        )
        self.assertEqual(current["status"], "reconciliation_required")
        self.assertEqual(current["receipt"]["effectState"], "unknown")

    def test_handler_registry_rejects_untrusted_or_invalid_entries(self):
        with self.assertRaisesRegex(ValueError, "operation_handler_invalid"):
            OperationWorker(self.store, handlers={("../shell", "install"): lambda *_: {}})
        with self.assertRaisesRegex(ValueError, "operation_worker_poll_interval_invalid"):
            OperationWorker(self.store, poll_interval=10)


    def test_target_preflight_passes_without_claiming_mutation_success(self):
        target = dict(self.manifest["target"])
        handler = build_target_preflight_handler("swag", "install", target)
        worker = OperationWorker(
            self.store, handlers={("swag", "install"): handler}, poll_interval=0.01,
        )
        current = self._run_until_terminal(
            worker, self.manifest["operationId"], {"preflight_passed"},
        )
        self.assertEqual(current["status"], "preflight_passed")
        self.assertEqual(current["receipt"]["effectState"], "not_started")
        self.assertEqual(current["receipt"]["receiptCode"], "target_allowlist_matched")

    def test_target_preflight_rejects_mismatched_guest(self):
        target = dict(self.manifest["target"])
        target["guestId"] = 102
        handler = build_target_preflight_handler("swag", "install", target)
        worker = OperationWorker(
            self.store, handlers={("swag", "install"): handler}, poll_interval=0.01,
        )
        current = self._run_until_terminal(
            worker, self.manifest["operationId"], {"failed"},
        )
        self.assertEqual(current["status"], "failed")
        self.assertEqual(current["error"], "precondition_failed")
        self.assertEqual(current["receipt"]["effectState"], "not_started")
        self.assertEqual(current["receipt"]["receiptCode"], "preflight_target_mismatch")

    def test_target_preflight_honors_cancellation_before_checks(self):
        target = dict(self.manifest["target"])
        handler = build_target_preflight_handler("swag", "install", target)
        result = handler(self.manifest, lambda: True)
        self.assertEqual(result["outcome"], "cancelled")
        self.assertEqual(result["receipt"]["effectState"], "not_started")

    def test_target_preflight_factory_rejects_invalid_local_allowlist(self):
        target = dict(self.manifest["target"])
        target["guestId"] = True
        with self.assertRaisesRegex(ValueError, "preflight_target_invalid"):
            build_target_preflight_handler("swag", "install", target)



if __name__ == "__main__":
    unittest.main()
