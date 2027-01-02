"""Ed25519 verification for signed HIS V2 operation manifests.

Verification is fail-closed and uses the system OpenSSL binary with a
root-owned, read-only public-key directory. This module never executes jobs.
"""
from __future__ import annotations

import base64
import binascii
import json
import os
import re
import stat
import subprocess
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

OPENSSL_BIN = "/usr/bin/openssl"
MAX_MANIFEST_BYTES = 16 * 1024
MAX_MANIFEST_LIFETIME_SECONDS = 10 * 60
MAX_CLOCK_SKEW_SECONDS = 60
KEY_ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
OBJECT_ID_PATTERN = re.compile(r"[a-f0-9]{24}")
DIGEST_PATTERN = re.compile(r"[a-f0-9]{64}")
SERVICE_ID_PATTERN = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
OPERATIONS = frozenset({"install", "reconfigure", "update", "remove"})


class ManifestVerificationError(ValueError):
    """A signed operation manifest failed strict verification."""


def canonical_manifest_payload(manifest: dict[str, Any]) -> bytes:
    """Canonical JSON of every signed field except the detached signature."""
    payload = {key: value for key, value in manifest.items() if key != "signature"}
    return json.dumps(payload, separators=(",", ":"), sort_keys=True, ensure_ascii=True).encode("utf-8")


def _parse_time(value: Any, error_code: str) -> datetime:
    if not isinstance(value, str) or not 1 <= len(value) <= 40:
        raise ManifestVerificationError(error_code)
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ManifestVerificationError(error_code) from exc
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ManifestVerificationError(error_code)
    return parsed.astimezone(timezone.utc)


def _validate_shape(manifest: Any) -> dict[str, Any]:
    if not isinstance(manifest, dict):
        raise ManifestVerificationError("manifest_invalid")
    required = {
        "protocolVersion", "issuer", "audience", "operationId", "stepId",
        "planId", "planDigest", "serviceId", "operation", "target",
        "parameters", "issuedAt", "expiresAt", "nonce", "keyId", "signature",
    }
    if set(manifest) != required:
        raise ManifestVerificationError("manifest_shape_invalid")
    if type(manifest["protocolVersion"]) is not int or manifest["protocolVersion"] != 2:
        raise ManifestVerificationError("protocol_version_unsupported")
    for field in ("issuer", "audience"):
        if not isinstance(manifest[field], str) or not 1 <= len(manifest[field]) <= 128:
            raise ManifestVerificationError("manifest_identity_invalid")
    for field in ("operationId", "stepId", "nonce"):
        if not isinstance(manifest[field], str):
            raise ManifestVerificationError("manifest_id_invalid")
        try:
            uuid.UUID(manifest[field])
        except ValueError as exc:
            raise ManifestVerificationError("manifest_id_invalid") from exc
    if not isinstance(manifest["planId"], str) or not OBJECT_ID_PATTERN.fullmatch(manifest["planId"]):
        raise ManifestVerificationError("plan_id_invalid")
    if not isinstance(manifest["planDigest"], str) or not DIGEST_PATTERN.fullmatch(manifest["planDigest"]):
        raise ManifestVerificationError("plan_digest_invalid")
    if not isinstance(manifest["serviceId"], str) or not SERVICE_ID_PATTERN.fullmatch(manifest["serviceId"]):
        raise ManifestVerificationError("service_id_invalid")
    if not isinstance(manifest["operation"], str) or manifest["operation"] not in OPERATIONS:
        raise ManifestVerificationError("operation_not_allowed")
    target = manifest["target"]
    if not isinstance(target, dict) or set(target) - {
        "serverId", "guestType", "guestId", "instanceId", "parentInstanceId",
    }:
        raise ManifestVerificationError("target_shape_invalid")
    if not {"serverId", "guestType", "guestId", "instanceId"}.issubset(target):
        raise ManifestVerificationError("target_shape_invalid")
    if not isinstance(target["serverId"], str) or not OBJECT_ID_PATTERN.fullmatch(target["serverId"]):
        raise ManifestVerificationError("target_server_invalid")
    if not isinstance(target["guestType"], str) or target["guestType"] not in {"ct", "vm"}:
        raise ManifestVerificationError("target_type_invalid")
    if type(target["guestId"]) is not int or not 1 <= target["guestId"] <= 999999999:
        raise ManifestVerificationError("target_guest_invalid")
    if not isinstance(target["instanceId"], str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", target["instanceId"]):
        raise ManifestVerificationError("target_instance_invalid")
    if "parentInstanceId" in target and (
        not isinstance(target["parentInstanceId"], str)
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", target["parentInstanceId"])
    ):
        raise ManifestVerificationError("target_parent_invalid")
    if manifest["parameters"] != {}:
        raise ManifestVerificationError("parameters_not_enabled")
    if not isinstance(manifest["keyId"], str) or not KEY_ID_PATTERN.fullmatch(manifest["keyId"]):
        raise ManifestVerificationError("key_id_invalid")
    if not isinstance(manifest["signature"], str) or len(manifest["signature"]) > 128:
        raise ManifestVerificationError("signature_invalid")
    if len(canonical_manifest_payload(manifest)) + len(manifest["signature"]) > MAX_MANIFEST_BYTES:
        raise ManifestVerificationError("manifest_too_large")
    return manifest



def _assert_no_symlink_components(path: str | Path, error_code: str) -> Path:
    """Reject symlinks in every existing component of an absolute key path."""
    value = Path(path)
    if not value.is_absolute():
        raise ManifestVerificationError(error_code)
    current = Path("/")
    for component in value.parts[1:]:
        current = current / component
        try:
            info = current.lstat()
        except FileNotFoundError as exc:
            # The final key file may legitimately be absent; let its caller
            # report the specific unavailable-key error. Missing ancestors
            # still make the configured path invalid.
            if current == value:
                return value
            raise ManifestVerificationError(error_code) from exc
        except OSError as exc:
            raise ManifestVerificationError(error_code) from exc
        if stat.S_ISLNK(info.st_mode):
            raise ManifestVerificationError(error_code)
    return value


def _validate_key_directory(key_directory: str | Path, required_uid: int) -> Path:
    directory = _assert_no_symlink_components(key_directory, "key_directory_permissions_invalid")
    try:
        info = directory.lstat()
    except OSError as exc:
        raise ManifestVerificationError("key_directory_unavailable") from exc
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != required_uid or info.st_mode & 0o022:
        raise ManifestVerificationError("key_directory_permissions_invalid")
    # Validate the complete ancestor chain, not only the immediate parent.
    # A writable grandparent could otherwise rename the trusted key directory.
    for parent in directory.parents:
        try:
            parent_info = parent.lstat()
        except OSError as exc:
            raise ManifestVerificationError("key_directory_permissions_invalid") from exc
        if not stat.S_ISDIR(parent_info.st_mode) or stat.S_ISLNK(parent_info.st_mode):
            raise ManifestVerificationError("key_directory_permissions_invalid")
        if parent_info.st_uid not in {0, required_uid}:
            raise ManifestVerificationError("key_directory_permissions_invalid")
        if parent_info.st_mode & 0o022 and not (
            parent_info.st_uid == 0 and parent_info.st_mode & stat.S_ISVTX
        ):
            raise ManifestVerificationError("key_directory_permissions_invalid")
    return directory


def _load_ed25519_key(key_path: Path, required_uid: int) -> None:
    key_path = _assert_no_symlink_components(key_path, "signing_key_permissions_invalid")
    try:
        info = key_path.lstat()
    except OSError as exc:
        raise ManifestVerificationError("signing_key_unavailable") from exc
    if not stat.S_ISREG(info.st_mode) or info.st_uid != required_uid or info.st_mode & 0o022 or info.st_size > 4096:
        raise ManifestVerificationError("signing_key_permissions_invalid")
    if info.st_mode & 0o022:
        raise ManifestVerificationError("signing_key_permissions_invalid")
    try:
        result = subprocess.run(
            [OPENSSL_BIN, "pkey", "-pubin", "-in", str(key_path), "-text", "-noout"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=3,
            check=False,
            close_fds=True,
            env={"PATH": "/usr/bin:/bin", "LANG": "C", "LC_ALL": "C"},
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ManifestVerificationError("signing_key_unavailable") from exc
    if result.returncode != 0 or b"ED25519 Public-Key:" not in result.stdout:
        raise ManifestVerificationError("signing_key_algorithm_invalid")


def validate_key_directory(key_directory: str | Path, required_uid: int = 0) -> Path:
    """Validate the root-owned keyring and every installed Ed25519 public key."""
    directory = _validate_key_directory(key_directory, required_uid)
    key_files = sorted(directory.glob("*.pub.pem"))
    if not key_files:
        raise ManifestVerificationError("key_directory_empty")
    for key_path in key_files:
        _load_ed25519_key(key_path, required_uid)
    return directory


def verify_signed_manifest(
    manifest: Any,
    *,
    key_directory: str | Path,
    expected_audience: str,
    expected_issuer: str = "proxui",
    required_uid: int = 0,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Validate and verify an Ed25519-signed V2 manifest.

    The caller must additionally authenticate the HTTP peer with mTLS and
    persist the verified manifest through OperationStore. No dispatch occurs.
    """
    value = _validate_shape(manifest)
    if not expected_audience or value["audience"] != expected_audience:
        raise ManifestVerificationError("manifest_audience_mismatch")
    if value["issuer"] != expected_issuer:
        raise ManifestVerificationError("manifest_issuer_mismatch")
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None or current.utcoffset() is None:
        raise ValueError("now_must_be_timezone_aware")
    current = current.astimezone(timezone.utc)
    issued_at = _parse_time(value["issuedAt"], "manifest_issued_at_invalid")
    expires_at = _parse_time(value["expiresAt"], "manifest_expiry_invalid")
    if issued_at > current + timedelta(seconds=MAX_CLOCK_SKEW_SECONDS):
        raise ManifestVerificationError("manifest_issued_in_future")
    if expires_at <= current:
        raise ManifestVerificationError("manifest_expired")
    if expires_at <= issued_at or (expires_at - issued_at).total_seconds() > MAX_MANIFEST_LIFETIME_SECONDS:
        raise ManifestVerificationError("manifest_lifetime_invalid")
    if (current - issued_at).total_seconds() > MAX_MANIFEST_LIFETIME_SECONDS + MAX_CLOCK_SKEW_SECONDS:
        raise ManifestVerificationError("manifest_too_old")

    try:
        signature = base64.b64decode(value["signature"], validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ManifestVerificationError("signature_encoding_invalid") from exc
    if len(signature) != 64 or base64.b64encode(signature).decode("ascii") != value["signature"]:
        raise ManifestVerificationError("signature_encoding_invalid")

    directory = _validate_key_directory(key_directory, required_uid)
    key_path = directory / (value["keyId"] + ".pub.pem")
    _load_ed25519_key(key_path, required_uid)
    payload = canonical_manifest_payload(value)
    signature_path: Path | None = None
    payload_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(prefix=".his-signature-", dir=directory, delete=False) as handle:
            signature_path = Path(handle.name)
            os.chmod(signature_path, 0o600)
            handle.write(signature)
        with tempfile.NamedTemporaryFile(prefix=".his-payload-", dir=directory, delete=False) as handle:
            payload_path = Path(handle.name)
            os.chmod(payload_path, 0o600)
            handle.write(payload)
        result = subprocess.run(
            [
                OPENSSL_BIN, "pkeyutl", "-verify", "-pubin",
                "-inkey", str(key_path), "-rawin",
                "-in", str(payload_path), "-sigfile", str(signature_path),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=3,
            check=False,
            close_fds=True,
            env={"PATH": "/usr/bin:/bin", "LANG": "C", "LC_ALL": "C"},
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ManifestVerificationError("signature_verification_unavailable") from exc
    finally:
        if signature_path is not None:
            signature_path.unlink(missing_ok=True)
        if payload_path is not None:
            payload_path.unlink(missing_ok=True)
    if result.returncode != 0:
        raise ManifestVerificationError("signature_invalid")
    return value
