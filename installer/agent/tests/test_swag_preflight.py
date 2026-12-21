import sys
import tempfile
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from operation_store import OperationStore, manifest_digest
from operation_worker import OperationWorker
from swag_preflight import (
    ServicePreflightError,
    _validate_running_swag_observation,
    build_swag_reconfigure_preflight,
    dispatch_swag_status,
)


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
        "operation": "reconfigure",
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


def _observation(state="running", component_state="running", *, guest_id=101, observed_at=None):
    return {
        "schemaVersion": 1,
        "serviceId": "swag",
        "operation": "status",
        "guestId": guest_id,
        "state": state,
        "components": [{"name": "swag", "state": component_state}],
        "observedAt": (observed_at or datetime.now(timezone.utc)).isoformat(),
    }


class SwagPreflightTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.store = OperationStore(Path(self.directory.name) / "operations.sqlite3")
        self.manifest = _manifest()
        self.store.accept(self.manifest, manifest_digest(self.manifest))
        self.store.queue(self.manifest["operationId"])
        self.target = dict(self.manifest["target"])

    def tearDown(self):
        self.directory.cleanup()

    def _run_until_terminal(self, handler, expected):
        worker = OperationWorker(
            self.store, handlers={("swag", "reconfigure"): handler}, poll_interval=0.01,
        )
        worker.start()
        try:
            deadline = time.monotonic() + 2
            while time.monotonic() < deadline:
                current = self.store.get(self.manifest["operationId"])
                if current and current["status"] in expected:
                    return current
                time.sleep(0.01)
            self.fail("worker_did_not_finish")
        finally:
            worker.stop()
            worker.join(timeout=2)

    def test_running_swag_status_passes_read_only_preflight(self):
        calls = []
        handler = build_swag_reconfigure_preflight(
            self.target, status_probe=lambda: (calls.append("probe") or _observation()),
        )
        current = self._run_until_terminal(handler, {"preflight_passed"})
        self.assertEqual(current["status"], "preflight_passed")
        self.assertEqual(current["receipt"]["effectState"], "not_started")
        self.assertEqual(current["receipt"]["receiptCode"], "swag_live_status_running")
        self.assertEqual(calls, ["probe"])

    def test_stopped_or_degraded_swag_fails_precondition_without_effect(self):
        for state, component in (("stopped", "stopped"), ("degraded", "exited")):
            with self.subTest(state=state):
                observation = _observation(state, component)
                with self.assertRaisesRegex(ServicePreflightError, "service_not_ready"):
                    _validate_running_swag_observation(observation, guest_id=101)

    def test_wrong_guest_id_fails_precondition(self):
        with self.assertRaisesRegex(ServicePreflightError, "service_not_ready"):
            _validate_running_swag_observation(_observation(guest_id=102), guest_id=101)

    def test_stale_status_observation_fails_closed(self):
        stale = datetime.now(timezone.utc) - timedelta(seconds=30)
        with self.assertRaisesRegex(ServicePreflightError, "status_observation_stale"):
            _validate_running_swag_observation(
                _observation(observed_at=stale), guest_id=101,
            )

    def test_probe_failure_is_a_failed_precondition_not_ambiguous_mutation(self):
        def unavailable():
            raise RuntimeError("private probe detail")

        handler = build_swag_reconfigure_preflight(self.target, status_probe=unavailable)
        current = self._run_until_terminal(handler, {"failed"})
        self.assertEqual(current["status"], "failed")
        self.assertEqual(current["error"], "precondition_failed")
        self.assertEqual(current["receipt"]["effectState"], "not_started")
        self.assertEqual(current["receipt"]["receiptCode"], "live_status_unavailable")
        self.assertNotIn("private", str(current))

    def test_cancel_during_probe_prevents_preflight_pass(self):
        cancelled = [False]

        def probe():
            cancelled[0] = True
            return _observation()

        handler = build_swag_reconfigure_preflight(self.target, status_probe=probe)
        result = handler(self.manifest, lambda: cancelled[0])
        self.assertEqual(result["outcome"], "cancelled")
        self.assertEqual(result["receipt"]["effectState"], "not_started")

    def test_future_status_observation_fails_closed(self):
        future = datetime.now(timezone.utc) + timedelta(seconds=10)
        with self.assertRaisesRegex(ServicePreflightError, "status_observation_stale"):
            _validate_running_swag_observation(
                _observation(observed_at=future), guest_id=101,
            )

    def test_cancel_before_probe_skips_live_status(self):
        calls = []
        handler = build_swag_reconfigure_preflight(
            self.target, status_probe=lambda: (calls.append("probe") or _observation()),
        )
        result = handler(self.manifest, lambda: True)
        self.assertEqual(result["outcome"], "cancelled")
        self.assertEqual(calls, [])

    def test_dispatch_swag_status_uses_fixed_read_only_request(self):
        request_id = str(uuid.uuid4())
        response = {
            "schemaVersion": 1,
            "requestId": request_id,
            "result": _observation(),
        }
        with patch("swag_preflight.uuid.uuid4", return_value=uuid.UUID(request_id)), patch(
            "swag_preflight.dispatch", return_value=response,
        ) as dispatch_mock:
            result = dispatch_swag_status()
        self.assertEqual(result, response["result"])
        request = dispatch_mock.call_args.args[0]
        self.assertIn(b'"serviceId":"swag"', request)
        self.assertIn(b'"operation":"status"', request)

    def test_factory_rejects_non_ct_target(self):
        invalid = dict(self.target)
        invalid["guestType"] = "vm"
        with self.assertRaisesRegex(ValueError, "swag_preflight_target_invalid"):
            build_swag_reconfigure_preflight(invalid)


if __name__ == "__main__":
    unittest.main()
