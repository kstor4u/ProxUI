import sys
import sqlite3
import tempfile
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from operation_store import OperationStore, OperationStoreError, manifest_digest


def _manifest(**overrides):
    value = {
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
        "issuedAt": datetime.now(timezone.utc).isoformat(),
        "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(),
        "nonce": str(uuid.uuid4()),
        "keyId": "proxui-test-2026",
        "signature": "A" * 88,
    }
    value.update(overrides)
    return value


def _receipt(effect="not_started", code="no_effect"):
    return {
        "effectState": effect,
        "receiptCode": code,
        "observedAt": datetime.now(timezone.utc).isoformat(),
    }


class OperationStoreTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / "operations.sqlite3"
        self.store = OperationStore(self.path)
        self.manifest = _manifest()
        self.digest = manifest_digest(self.manifest)

    def tearDown(self):
        self.directory.cleanup()

    def test_database_path_rejects_symlinked_ancestor(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            real_parent = root / "real"
            real_parent.mkdir()
            linked_parent = root / "linked"
            linked_parent.symlink_to(real_parent, target_is_directory=True)
            with self.assertRaisesRegex(OperationStoreError, "operation_store_path_invalid"):
                OperationStore(linked_parent / "operations.sqlite3")
            self.assertFalse((real_parent / "operations.sqlite3").exists())

    def test_database_path_rejects_symlinked_database_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "target.sqlite3"
            target.write_bytes(b"not a database")
            linked_database = root / "operations.sqlite3"
            linked_database.symlink_to(target)
            with self.assertRaisesRegex(OperationStoreError, "operation_store_path_invalid"):
                OperationStore(linked_database)
            self.assertEqual(target.read_bytes(), b"not a database")

    def test_database_path_rejects_relative_paths(self):
        with self.assertRaisesRegex(OperationStoreError, "operation_store_path_invalid"):
            OperationStore("relative/operations.sqlite3")

    def _queued(self):
        accepted, created = self.store.accept(self.manifest, self.digest)
        self.assertTrue(created)
        self.assertEqual(accepted["status"], "accepted")
        return self.store.queue(self.manifest["operationId"])

    def test_accept_expires_stale_unstarted_operations_before_capacity_check(self):
        for _ in range(128):
            manifest = _manifest(expiresAt=(datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat())
            self.store.accept(manifest, manifest_digest(manifest))
            with sqlite3.connect(self.path) as connection:
                connection.execute("UPDATE lifecycle_operations SET expires_at=? WHERE operation_id=?", (int(datetime.now(timezone.utc).timestamp()) - 1, manifest["operationId"]))
        replacement = _manifest()
        accepted, created = self.store.accept(replacement, manifest_digest(replacement))
        self.assertTrue(created)
        self.assertEqual(accepted["status"], "accepted")
        with sqlite3.connect(self.path) as connection:
            expired = connection.execute("SELECT COUNT(*) FROM lifecycle_operations WHERE status='expired'").fetchone()[0]
        self.assertEqual(expired, 0)

    def test_reconciliation_required_does_not_consume_active_queue_capacity(self):
        for _ in range(128):
            manifest = _manifest()
            self.store.accept(manifest, manifest_digest(manifest))
            self.store.queue(manifest["operationId"])
            self.store.claim_specific(manifest["operationId"])
            self.store.finish(manifest["operationId"], "reconciliation_required", receipt=_receipt("unknown", "result_unknown"))
        replacement = _manifest()
        accepted, created = self.store.accept(replacement, manifest_digest(replacement))
        self.assertTrue(created)
        self.assertEqual(accepted["status"], "accepted")
        with sqlite3.connect(self.path) as connection:
            unresolved = connection.execute("SELECT COUNT(*) FROM lifecycle_operations WHERE status='reconciliation_required'").fetchone()[0]
        self.assertEqual(unresolved, 128)

    def test_accept_is_idempotent_for_exact_manifest(self):
        first, created = self.store.accept(self.manifest, self.digest)
        second, created_again = self.store.accept(self.manifest, self.digest)
        self.assertTrue(created)
        self.assertFalse(created_again)
        self.assertEqual(first["operationId"], second["operationId"])

    def test_reusing_operation_id_with_different_manifest_is_rejected(self):
        self.store.accept(self.manifest, self.digest)
        changed = dict(self.manifest, serviceId="dns")
        with self.assertRaisesRegex(OperationStoreError, "operation_id_reused"):
            self.store.accept(changed, manifest_digest(changed))

    def test_nonce_reuse_across_operation_ids_is_rejected(self):
        self.store.accept(self.manifest, self.digest)
        changed = _manifest(nonce=self.manifest["nonce"])
        with self.assertRaisesRegex(OperationStoreError, "manifest_nonce_reused"):
            self.store.accept(changed, manifest_digest(changed))

    def test_digest_mismatch_is_rejected(self):
        with self.assertRaisesRegex(OperationStoreError, "manifest_digest_mismatch"):
            self.store.accept(self.manifest, "d" * 64)

    def test_unknown_fields_and_nonempty_parameters_are_rejected(self):
        with self.assertRaisesRegex(OperationStoreError, "manifest_shape_invalid"):
            self.store.accept(dict(self.manifest, command="uptime"), manifest_digest(dict(self.manifest, command="uptime")))
        changed = dict(self.manifest, parameters={"path": "/tmp/x"})
        with self.assertRaisesRegex(OperationStoreError, "parameters_not_enabled"):
            self.store.accept(changed, manifest_digest(changed))

    def test_claim_specific_persists_expiry_at_deadline(self):
        self._queued()
        with sqlite3.connect(self.path) as connection:
            connection.execute(
                "UPDATE lifecycle_operations SET expires_at=? WHERE operation_id=?",
                (int(datetime.now(timezone.utc).timestamp()) - 1, self.manifest["operationId"]),
            )
        with self.assertRaisesRegex(OperationStoreError, "operation_expired"):
            self.store.claim_specific(self.manifest["operationId"])
        self.assertEqual(self.store.get(self.manifest["operationId"])["status"], "expired")

    def test_claim_and_verified_success(self):
        self._queued()
        claimed = self.store.claim_next()
        self.assertEqual(claimed["status"], "running")
        done = self.store.finish(self.manifest["operationId"], "succeeded", receipt=_receipt("verified", "postconditions_verified"))
        self.assertEqual(done["status"], "succeeded")

    def test_success_without_verified_effect_is_rejected(self):
        self._queued()
        self.store.claim_next()
        with self.assertRaisesRegex(OperationStoreError, "success_requires_verified_effect"):
            self.store.finish(self.manifest["operationId"], "succeeded", receipt=_receipt())

    def test_queued_cancel_has_no_effect(self):
        self._queued()
        cancelled = self.store.request_cancel(self.manifest["operationId"])
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertIsNone(self.store.claim_next())

    def test_running_cancel_is_cooperative_and_requires_receipt(self):
        self._queued()
        self.store.claim_next()
        requested = self.store.request_cancel(self.manifest["operationId"])
        self.assertEqual(requested["status"], "cancel_requested")
        with self.assertRaisesRegex(OperationStoreError, "cancel_requires_no_effect"):
            self.store.finish(self.manifest["operationId"], "cancelled", receipt=_receipt("partial", "partial_change"))
        cancelled = self.store.finish(self.manifest["operationId"], "cancelled", receipt=_receipt())
        self.assertEqual(cancelled["status"], "cancelled")

    def test_preflight_cannot_complete_after_cancel_request(self):
        self._queued()
        self.store.claim_next()
        self.store.request_cancel(self.manifest["operationId"])
        with self.assertRaisesRegex(OperationStoreError, "operation_transition_conflict"):
            self.store.finish(
                self.manifest["operationId"],
                "preflight_passed",
                receipt=_receipt("not_started", "target_allowlist_matched"),
            )
        cancelled = self.store.finish(
            self.manifest["operationId"], "cancelled", receipt=_receipt(),
        )
        self.assertEqual(cancelled["status"], "cancelled")

    def test_ambiguous_result_requires_reconciliation(self):
        self._queued()
        self.store.claim_next()
        with self.assertRaisesRegex(OperationStoreError, "ambiguous_failure_requires_reconciliation"):
            self.store.finish(self.manifest["operationId"], "failed", receipt=_receipt("unknown", "unknown"), error_code="operation_failed")
        result = self.store.finish(
            self.manifest["operationId"], "reconciliation_required",
            receipt=_receipt("unknown", "result_unknown"),
        )
        self.assertEqual(result["status"], "reconciliation_required")

    def test_restart_never_requeues_running_mutation(self):
        self._queued()
        self.store.claim_next()
        restarted = OperationStore(self.path)
        current = restarted.get(self.manifest["operationId"])
        self.assertEqual(current["status"], "reconciliation_required")
        self.assertIsNone(restarted.claim_next())

    def test_restart_converts_cancel_requested_to_reconciliation(self):
        self._queued()
        self.store.claim_next()
        self.store.request_cancel(self.manifest["operationId"])
        restarted = OperationStore(self.path)
        self.assertEqual(restarted.get(self.manifest["operationId"])["status"], "reconciliation_required")

    def test_cannot_finish_without_running_claim(self):
        self.store.accept(self.manifest, self.digest)
        with self.assertRaisesRegex(OperationStoreError, "operation_transition_conflict"):
            self.store.finish(self.manifest["operationId"], "cancelled", receipt=_receipt())

    def test_expired_manifest_is_rejected(self):
        expired = _manifest(expiresAt=(datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat())
        with self.assertRaisesRegex(OperationStoreError, "manifest_expired"):
            self.store.accept(expired, manifest_digest(expired))


if __name__ == "__main__":
    unittest.main()
