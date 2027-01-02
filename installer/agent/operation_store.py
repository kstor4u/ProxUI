"""Durable V2 lifecycle-operation state store.

This module deliberately does not dispatch commands. It stores validated,
digest-bound operation manifests and enforces fail-closed state transitions.
Unlike the read-only status queue, interrupted mutations are never requeued.
"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import stat
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MAX_ACTIVE_OPERATIONS = 128
OPERATION_RETENTION_SECONDS = 30 * 24 * 60 * 60
MAX_MANIFEST_BYTES = 16 * 1024
MAX_RECEIPT_BYTES = 8 * 1024
MAX_MANIFEST_LIFETIME_SECONDS = 10 * 60

STATES = frozenset({
    "accepted", "queued", "running", "cancel_requested",
    "succeeded", "failed", "cancelled", "preflight_passed", "reconciliation_required", "expired",
})
TERMINAL_STATES = frozenset({"succeeded", "failed", "cancelled", "preflight_passed", "expired"})
OPERATIONS = frozenset({"install", "reconfigure", "update", "remove"})
EFFECT_STATES = frozenset({"not_started", "verified", "partial", "unknown"})
SERVICE_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
OBJECT_ID = re.compile(r"[a-f0-9]{24}")
SHA256 = re.compile(r"[a-f0-9]{64}")


class OperationStoreError(ValueError):
    """A lifecycle operation violated its durable state contract."""


def _assert_safe_database_path(path: str | Path) -> Path:
    """Reject relative, traversing and symlinked SQLite path components."""
    candidate = Path(path)
    if not candidate.is_absolute() or ".." in candidate.parts:
        raise OperationStoreError("operation_store_path_invalid")
    current = Path(candidate.anchor)
    for component in candidate.parts[1:]:
        current = current / component
        try:
            info = current.lstat()
        except FileNotFoundError:
            continue
        except OSError as exc:
            raise OperationStoreError("operation_store_path_invalid") from exc
        if stat.S_ISLNK(info.st_mode):
            raise OperationStoreError("operation_store_path_invalid")
        if current != candidate and not stat.S_ISDIR(info.st_mode):
            raise OperationStoreError("operation_store_path_invalid")
        if current == candidate and not stat.S_ISREG(info.st_mode):
            raise OperationStoreError("operation_store_path_invalid")
    return candidate


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime | None = None) -> str:
    current = value or _utc_now()
    if current.tzinfo is None or current.utcoffset() is None:
        raise ValueError("timezone_required")
    return current.astimezone(timezone.utc).isoformat()


def _canonical_json(value: Any) -> bytes:
    return json.dumps(value, separators=(",", ":"), sort_keys=True, ensure_ascii=True).encode("utf-8")


def manifest_digest(manifest: dict[str, Any]) -> str:
    return hashlib.sha256(_canonical_json(manifest)).hexdigest()


def validate_manifest(manifest: Any) -> dict[str, Any]:
    """Validate the deliberately narrow V2 storage envelope (not its signature)."""
    if not isinstance(manifest, dict):
        raise OperationStoreError("manifest_invalid")
    required = {
        "protocolVersion", "issuer", "audience", "operationId", "stepId",
        "planId", "planDigest", "serviceId", "operation", "target",
        "parameters", "issuedAt", "expiresAt", "nonce", "keyId", "signature",
    }
    if set(manifest) != required:
        raise OperationStoreError("manifest_shape_invalid")
    if type(manifest["protocolVersion"]) is not int or manifest["protocolVersion"] != 2:
        raise OperationStoreError("protocol_version_unsupported")
    for key in ("issuer", "audience"):
        if not isinstance(manifest[key], str) or not 1 <= len(manifest[key]) <= 128:
            raise OperationStoreError("manifest_identity_invalid")
    for key in ("operationId", "stepId", "nonce"):
        if not isinstance(manifest[key], str):
            raise OperationStoreError("manifest_id_invalid")
        try:
            uuid.UUID(manifest[key])
        except ValueError as exc:
            raise OperationStoreError("manifest_id_invalid") from exc
    if not isinstance(manifest["keyId"], str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", manifest["keyId"]):
        raise OperationStoreError("key_id_invalid")
    if not isinstance(manifest["signature"], str) or not 1 <= len(manifest["signature"]) <= 128:
        raise OperationStoreError("signature_invalid")
    if not isinstance(manifest["planId"], str) or not OBJECT_ID.fullmatch(manifest["planId"]):
        raise OperationStoreError("plan_id_invalid")
    if not isinstance(manifest["planDigest"], str) or not SHA256.fullmatch(manifest["planDigest"]):
        raise OperationStoreError("plan_digest_invalid")
    if not isinstance(manifest["serviceId"], str) or not SERVICE_ID.fullmatch(manifest["serviceId"]):
        raise OperationStoreError("service_id_invalid")
    if not isinstance(manifest["operation"], str) or manifest["operation"] not in OPERATIONS:
        raise OperationStoreError("operation_not_allowed")
    target = manifest["target"]
    if not isinstance(target, dict) or set(target) - {
        "serverId", "guestType", "guestId", "instanceId", "parentInstanceId",
    }:
        raise OperationStoreError("target_shape_invalid")
    if not {"serverId", "guestType", "guestId", "instanceId"}.issubset(target):
        raise OperationStoreError("target_shape_invalid")
    if not isinstance(target["serverId"], str) or not OBJECT_ID.fullmatch(target["serverId"]):
        raise OperationStoreError("target_server_invalid")
    if not isinstance(target["guestType"], str) or target["guestType"] not in {"ct", "vm"}:
        raise OperationStoreError("target_type_invalid")
    if type(target["guestId"]) is not int or not 1 <= target["guestId"] <= 999999999:
        raise OperationStoreError("target_guest_invalid")
    if not isinstance(target["instanceId"], str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", target["instanceId"]):
        raise OperationStoreError("target_instance_invalid")
    if "parentInstanceId" in target and (
        not isinstance(target["parentInstanceId"], str)
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", target["parentInstanceId"])
    ):
        raise OperationStoreError("target_parent_invalid")
    # Until a service-specific parameter schema and mapping are audited, no
    # remote parameters are accepted at all.
    if manifest["parameters"] != {}:
        raise OperationStoreError("parameters_not_enabled")
    if not isinstance(manifest["issuedAt"], str) or len(manifest["issuedAt"]) > 40:
        raise OperationStoreError("manifest_issued_at_invalid")
    try:
        issued = datetime.fromisoformat(manifest["issuedAt"].replace("Z", "+00:00"))
    except ValueError as exc:
        raise OperationStoreError("manifest_issued_at_invalid") from exc
    if issued.tzinfo is None or issued.utcoffset() is None:
        raise OperationStoreError("manifest_issued_at_timezone_required")
    if not isinstance(manifest["expiresAt"], str) or len(manifest["expiresAt"]) > 40:
        raise OperationStoreError("manifest_expiry_invalid")
    try:
        expiry = datetime.fromisoformat(manifest["expiresAt"].replace("Z", "+00:00"))
    except ValueError as exc:
        raise OperationStoreError("manifest_expiry_invalid") from exc
    if expiry.tzinfo is None or expiry.utcoffset() is None:
        raise OperationStoreError("manifest_expiry_timezone_required")
    encoded = _canonical_json(manifest)
    if len(encoded) > MAX_MANIFEST_BYTES:
        raise OperationStoreError("manifest_too_large")
    return manifest


class OperationStore:
    """SQLite state machine for signed V2 operation envelopes; no command runner."""

    def __init__(self, database_path: str | Path):
        safe_path = _assert_safe_database_path(database_path)
        safe_path.parent.mkdir(parents=True, exist_ok=True)
        # Re-check after directory creation so newly introduced or replaced
        # ancestors cannot be followed by SQLite during initialisation.
        self.database_path = str(_assert_safe_database_path(safe_path))
        with closing(self._connect()) as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.execute(
                """CREATE TABLE IF NOT EXISTS lifecycle_operations (
                    operation_id TEXT PRIMARY KEY,
                    step_id TEXT NOT NULL UNIQUE,
                    plan_id TEXT NOT NULL,
                    plan_digest TEXT NOT NULL,
                    manifest_sha256 TEXT NOT NULL,
                    manifest_json TEXT NOT NULL,
                    status TEXT NOT NULL,
                    cancel_requested_at TEXT,
                    receipt_json TEXT,
                    error_code TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    nonce TEXT
                )"""
            )
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(lifecycle_operations)")}
            if "nonce" not in columns:
                connection.execute("ALTER TABLE lifecycle_operations ADD COLUMN nonce TEXT")
                connection.execute("UPDATE lifecycle_operations SET nonce=operation_id WHERE nonce IS NULL")
            connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_lifecycle_operations_nonce ON lifecycle_operations(nonce)")
            # A mutation may have happened before a crash but before its receipt
            # was committed. It is unsafe to retry: force explicit reconciliation.
            connection.execute(
                """UPDATE lifecycle_operations
                   SET status='reconciliation_required', updated_at=?
                   WHERE status IN ('running','cancel_requested')""",
                (_iso(),),
            )

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database_path, timeout=5, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout = 5000")
        return connection

    @staticmethod
    def _public(row: sqlite3.Row) -> dict[str, Any]:
        value: dict[str, Any] = {
            "operationId": row["operation_id"],
            "stepId": row["step_id"],
            "planId": row["plan_id"],
            "planDigest": row["plan_digest"],
            "manifestSha256": row["manifest_sha256"],
            "status": row["status"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }
        if row["receipt_json"]:
            value["receipt"] = json.loads(row["receipt_json"])
        if row["error_code"]:
            value["error"] = row["error_code"]
        return value

    def accept(self, manifest: Any, expected_digest: str) -> tuple[dict[str, Any], bool]:
        value = validate_manifest(manifest)
        if not isinstance(expected_digest, str) or not SHA256.fullmatch(expected_digest):
            raise OperationStoreError("manifest_digest_invalid")
        actual_digest = manifest_digest(value)
        if actual_digest != expected_digest:
            raise OperationStoreError("manifest_digest_mismatch")
        expiry = datetime.fromisoformat(value["expiresAt"].replace("Z", "+00:00"))
        now = _utc_now()
        if expiry <= now:
            raise OperationStoreError("manifest_expired")
        if (expiry - now).total_seconds() > MAX_MANIFEST_LIFETIME_SECONDS:
            raise OperationStoreError("manifest_lifetime_too_long")
        encoded = _canonical_json(value).decode("utf-8")
        now_text = _iso(now)
        expiry_epoch = int(expiry.timestamp())
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            # Expired work that never started must stop consuming queue capacity.
            # Ambiguous operations stay durable for reconciliation and are not deleted.
            connection.execute(
                "UPDATE lifecycle_operations SET status='expired', updated_at=? WHERE expires_at<=? AND status IN ('accepted','queued')",
                (now_text, int(now.timestamp())),
            )
            connection.execute(
                "DELETE FROM lifecycle_operations WHERE expires_at < ? AND status IN ('succeeded','failed','cancelled','preflight_passed','expired')",
                (int(now.timestamp()),),
            )
            existing = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE operation_id=?",
                (value["operationId"],),
            ).fetchone()
            if existing is not None:
                connection.execute("COMMIT")
                if existing["manifest_sha256"] != actual_digest:
                    raise OperationStoreError("operation_id_reused")
                return self._public(existing), False
            nonce_owner = connection.execute(
                "SELECT operation_id FROM lifecycle_operations WHERE nonce=?",
                (value["nonce"],),
            ).fetchone()
            if nonce_owner is not None:
                connection.execute("ROLLBACK")
                raise OperationStoreError("manifest_nonce_reused")
            active = connection.execute(
                "SELECT COUNT(*) FROM lifecycle_operations WHERE status IN ('accepted','queued','running','cancel_requested') AND expires_at>?", (int(now.timestamp()),)
            ).fetchone()[0]
            if active >= MAX_ACTIVE_OPERATIONS:
                connection.execute("ROLLBACK")
                raise OperationStoreError("operation_queue_full")
            connection.execute(
                """INSERT INTO lifecycle_operations (
                    operation_id, step_id, plan_id, plan_digest, manifest_sha256,
                    manifest_json, status, created_at, updated_at, expires_at, nonce
                ) VALUES (?, ?, ?, ?, ?, ?, 'accepted', ?, ?, ?, ?)""",
                (
                    value["operationId"], value["stepId"], value["planId"],
                    value["planDigest"], actual_digest, encoded,
                    now_text, now_text, expiry_epoch, value["nonce"],
                ),
            )
            row = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE operation_id=?",
                (value["operationId"],),
            ).fetchone()
            connection.execute("COMMIT")
            return self._public(row), True

    def queue(self, operation_id: str) -> dict[str, Any]:
        now = _iso()
        with closing(self._connect()) as connection:
            cursor = connection.execute(
                "UPDATE lifecycle_operations SET status='queued', updated_at=? WHERE operation_id=? AND status='accepted' AND expires_at>?",
                (now, operation_id, int(_utc_now().timestamp())),
            )
            if cursor.rowcount != 1:
                raise OperationStoreError("operation_transition_conflict")
            row = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE operation_id=?", (operation_id,)
            ).fetchone()
            return self._public(row)

    def claim_specific(self, operation_id: str) -> dict[str, Any]:
        """Claim only the named queued operation; never consume another job."""
        try:
            normalized = str(uuid.UUID(operation_id))
        except (ValueError, AttributeError) as exc:
            raise OperationStoreError("operation_id_invalid") from exc
        now = _utc_now()
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            now_text = _iso(now)
            expired = connection.execute(
                "UPDATE lifecycle_operations SET status='expired', updated_at=? WHERE operation_id=? AND status='queued' AND expires_at<=?",
                (now_text, normalized, int(now.timestamp())),
            )
            if expired.rowcount:
                connection.execute("COMMIT")
                raise OperationStoreError("operation_expired")
            cursor = connection.execute(
                "UPDATE lifecycle_operations SET status='running', updated_at=? WHERE operation_id=? AND status='queued' AND expires_at>?",
                (now_text, normalized, int(now.timestamp())),
            )
            if cursor.rowcount != 1:
                connection.execute("ROLLBACK")
                raise OperationStoreError("operation_transition_conflict")
            row = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE operation_id=?", (normalized,)
            ).fetchone()
            connection.execute("COMMIT")
            return self._public(row)

    def claim_next(self) -> dict[str, Any] | None:
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            now = _utc_now()
            now_text = _iso(now)
            connection.execute(
                "UPDATE lifecycle_operations SET status='expired', updated_at=? WHERE status IN ('accepted','queued') AND expires_at<=?",
                (now_text, int(now.timestamp())),
            )
            row = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE status='queued' ORDER BY created_at LIMIT 1"
            ).fetchone()
            if row is None:
                connection.execute("COMMIT")
                return None
            cursor = connection.execute(
                "UPDATE lifecycle_operations SET status='running', updated_at=? WHERE operation_id=? AND status='queued'",
                (now_text, row["operation_id"]),
            )
            if cursor.rowcount != 1:
                connection.execute("ROLLBACK")
                return None
            updated = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE operation_id=?", (row["operation_id"],)
            ).fetchone()
            connection.execute("COMMIT")
            return self._public(updated)

    def request_cancel(self, operation_id: str) -> dict[str, Any]:
        now = _iso()
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE operation_id=?", (operation_id,)
            ).fetchone()
            if row is None:
                connection.execute("ROLLBACK")
                raise OperationStoreError("operation_not_found")
            if row["status"] in {"accepted", "queued"}:
                connection.execute(
                    "UPDATE lifecycle_operations SET status='cancelled', updated_at=? WHERE operation_id=? AND status IN ('accepted','queued')",
                    (now, operation_id),
                )
            elif row["status"] == "running":
                connection.execute(
                    "UPDATE lifecycle_operations SET status='cancel_requested', cancel_requested_at=?, updated_at=? WHERE operation_id=? AND status='running'",
                    (now, now, operation_id),
                )
            elif row["status"] in {"cancel_requested", "cancelled"}:
                pass
            else:
                connection.execute("ROLLBACK")
                raise OperationStoreError("operation_transition_conflict")
            updated = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE operation_id=?", (operation_id,)
            ).fetchone()
            connection.execute("COMMIT")
            return self._public(updated)

    def finish(
        self,
        operation_id: str,
        outcome: str,
        *,
        receipt: dict[str, Any] | None = None,
        error_code: str | None = None,
    ) -> dict[str, Any]:
        if not isinstance(outcome, str) or outcome not in {"succeeded", "failed", "cancelled", "preflight_passed", "reconciliation_required"}:
            raise OperationStoreError("operation_outcome_invalid")
        if outcome == "failed" and (not isinstance(error_code, str) or error_code not in {"operation_failed", "precondition_failed"}):
            raise OperationStoreError("operation_error_code_invalid")
        if outcome != "failed" and error_code is not None:
            raise OperationStoreError("operation_error_code_invalid")
        if not isinstance(receipt, dict) or set(receipt) != {"effectState", "receiptCode", "observedAt"}:
            raise OperationStoreError("operation_receipt_invalid")
        if not isinstance(receipt["effectState"], str) or receipt["effectState"] not in EFFECT_STATES:
            raise OperationStoreError("operation_receipt_invalid")
        if not isinstance(receipt["receiptCode"], str) or not re.fullmatch(r"[a-z0-9_]{1,64}", receipt["receiptCode"]):
            raise OperationStoreError("operation_receipt_invalid")
        if not isinstance(receipt["observedAt"], str) or len(receipt["observedAt"]) > 40:
            raise OperationStoreError("operation_receipt_invalid")
        try:
            observed = datetime.fromisoformat(receipt["observedAt"].replace("Z", "+00:00"))
        except ValueError as exc:
            raise OperationStoreError("operation_receipt_invalid") from exc
        if observed.tzinfo is None or observed.utcoffset() is None:
            raise OperationStoreError("operation_receipt_invalid")
        effect = receipt["effectState"]
        if outcome == "succeeded" and effect != "verified":
            raise OperationStoreError("success_requires_verified_effect")
        if outcome == "cancelled" and effect != "not_started":
            raise OperationStoreError("cancel_requires_no_effect")
        if outcome == "preflight_passed" and effect != "not_started":
            raise OperationStoreError("preflight_requires_no_effect")
        if outcome == "failed" and effect not in {"not_started", "verified"}:
            raise OperationStoreError("ambiguous_failure_requires_reconciliation")
        if outcome == "reconciliation_required" and effect not in {"partial", "unknown"}:
            raise OperationStoreError("reconciliation_requires_ambiguous_effect")
        receipt_json = _canonical_json(receipt)
        if len(receipt_json) > MAX_RECEIPT_BYTES:
            raise OperationStoreError("operation_receipt_too_large")
        now = _iso()
        with closing(self._connect()) as connection:
            allowed_source = "status='running'" if outcome == "preflight_passed" else "status IN ('running','cancel_requested')"
            cursor = connection.execute(
                """UPDATE lifecycle_operations
                   SET status=?, receipt_json=?, error_code=?, updated_at=?
                   WHERE operation_id=? AND """ + allowed_source,
                (outcome, receipt_json.decode("utf-8"), error_code, now, operation_id),
            )
            if cursor.rowcount != 1:
                raise OperationStoreError("operation_transition_conflict")
            row = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE operation_id=?", (operation_id,)
            ).fetchone()
            return self._public(row)

    def get_manifest_for_worker(self, operation_id: str) -> dict[str, Any] | None:
        """Return the private manifest only to an internal worker holding a claim."""
        try:
            normalized = str(uuid.UUID(operation_id))
        except (ValueError, AttributeError):
            raise OperationStoreError("operation_id_invalid")
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT manifest_json, status FROM lifecycle_operations WHERE operation_id=?",
                (normalized,),
            ).fetchone()
            if row is None:
                return None
            if row["status"] not in {"running", "cancel_requested"}:
                raise OperationStoreError("operation_not_claimed")
            return json.loads(row["manifest_json"])

    def get(self, operation_id: str) -> dict[str, Any] | None:
        try:
            normalized = str(uuid.UUID(operation_id))
        except (ValueError, AttributeError):
            raise OperationStoreError("operation_id_invalid")
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT * FROM lifecycle_operations WHERE operation_id=?", (normalized,)
            ).fetchone()
            return self._public(row) if row is not None else None
