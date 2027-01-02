#!/usr/bin/env python3
"""mTLS-only asynchronous HIS status API. Development implementation; not installed."""
from __future__ import annotations

import json
import os
import re
import signal
import sqlite3
import ssl
import stat
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

from protocol import (
    MAX_REQUEST_BYTES,
    ProtocolError,
    parse_remote_request,
    to_dispatch_payload,
)
from job_store import JobStore
from operation_store import OperationStore, OperationStoreError, manifest_digest
from manifest_verifier import (
    MAX_MANIFEST_BYTES,
    ManifestVerificationError,
    validate_key_directory,
    verify_signed_manifest,
)
from preflight_config import DEFAULT_TARGET_PATH, load_preflight_target
from swag_preflight import build_swag_reconfigure_preflight

DEFAULT_DB = "/var/lib/his-agent/jobs.sqlite3"
DEFAULT_CERT = "/etc/his-agent/tls/server.crt"
DEFAULT_KEY = "/etc/his-agent/tls/server.key"
DEFAULT_CA = "/etc/his-agent/tls/client-ca.crt"
MAX_RESPONSE_BYTES = 20 * 1024
CAPABILITIES = {
    "protocolVersion": 1,
    "operations": ["status"],
    "services": [
        "proxui", "docker", "docker-engine", "docker-apps", "swag", "monitor",
        "dns", "mail", "crowdsec", "node", "xmrig", "ai", "wireguard",
    ],
}


def _json_bytes(value: Any) -> bytes:
    raw = json.dumps(value, separators=(",", ":"), sort_keys=True).encode("utf-8")
    if len(raw) > MAX_RESPONSE_BYTES:
        raise ValueError("response_too_large")
    return raw


def _client_common_names(certificate: dict[str, Any]) -> set[str]:
    names: set[str] = set()
    for rdn in certificate.get("subject", ()):
        for key, value in rdn:
            if key == "commonName" and isinstance(value, str):
                names.add(value)
    return names


CLIENT_URI_PREFIX = "urn:proxui:instance:"


def _client_uri_names(certificate: dict[str, Any]) -> set[str]:
    names: set[str] = set()
    for kind, value in certificate.get("subjectAltName", ()):
        if kind == "URI" and isinstance(value, str):
            names.add(value)
    return names


def client_identity_allowed(certificate: dict[str, Any], allowed_common_names: set[str]) -> bool:
    """A client is accepted only if its CN is allowlisted AND its certificate
    carries the matching ``urn:proxui:instance:<CN>`` URI SAN issued by
    ``certificates/issue.sh``. A CN alone is not an identity."""
    uris = _client_uri_names(certificate)
    return any(
        CLIENT_URI_PREFIX + common_name in uris
        for common_name in _client_common_names(certificate) & allowed_common_names
    )


CLIENT_CN_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")


class AllowedClients:
    """Allowlisted client CNs, optionally re-read from a root-owned file.

    With a file configured the file is the only source: removing a CN there
    revokes that client on its next request, without restarting the agent. Any
    problem with the file (missing, wrong owner, writable by others, not a
    regular file) denies every client until it is fixed.
    """

    def __init__(self, static: set[str], file_path: str | None = None, required_uid: int = 0):
        self._static = frozenset(static)
        self._path = file_path
        self._required_uid = required_uid
        self._stamp: tuple[int, int, int] | None = None
        self._names: frozenset[str] = frozenset()
        self._lock = threading.Lock()

    def __call__(self) -> frozenset[str]:
        if not self._path:
            return self._static
        with self._lock:
            try:
                _assert_no_symlink_components(self._path, "allowed_client_file")
                info = os.lstat(self._path)
                parent_info = Path(self._path).parent.stat()
                if (
                    not stat.S_ISREG(info.st_mode) or info.st_uid != self._required_uid or info.st_mode & 0o022
                    or parent_info.st_uid != self._required_uid or parent_info.st_mode & 0o022
                ):
                    raise OSError("permissions")
                stamp = (info.st_mtime_ns, info.st_size, info.st_ino)
                if stamp != self._stamp:
                    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
                    descriptor = os.open(self._path, flags)
                    with os.fdopen(descriptor, "r", encoding="utf-8") as handle:
                        opened = os.fstat(handle.fileno())
                        if (
                            not stat.S_ISREG(opened.st_mode) or opened.st_uid != self._required_uid
                            or opened.st_mode & 0o022 or (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino)
                        ):
                            raise OSError("permissions")
                        text = handle.read(16384)
                    names = set()
                    for line in text.splitlines():
                        for token in re.split(r"[,\s]+", line.split("#", 1)[0]):
                            if CLIENT_CN_PATTERN.fullmatch(token):
                                names.add(token)
                    self._names = frozenset(names)
                    self._stamp = stamp
                return self._names
            except (OSError, RuntimeError, UnicodeDecodeError):
                self._stamp = None
                self._names = frozenset()
                return self._names


class RateLimiter:
    """Per-client token bucket: a burst of ``per_minute`` requests, refilled evenly."""

    def __init__(self, per_minute: int, clock: Any = time.monotonic):
        self._capacity = float(per_minute)
        self._rate = per_minute / 60.0
        self._clock = clock
        self._buckets: dict[str, tuple[float, float]] = {}
        self._lock = threading.Lock()

    def allow(self, client: str) -> bool:
        now = self._clock()
        with self._lock:
            tokens, stamp = self._buckets.get(client, (self._capacity, now))
            tokens = min(self._capacity, tokens + (now - stamp) * self._rate)
            if tokens < 1.0:
                self._buckets[client] = (tokens, now)
                return False
            self._buckets[client] = (tokens - 1.0, now)
            return True


def build_tls_context(ca_file: str, cert_file: str, key_file: str) -> ssl.SSLContext:
    """Create a server TLS context that requires a client certificate."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.verify_mode = ssl.CERT_REQUIRED
    context.load_verify_locations(cafile=ca_file)
    context.load_cert_chain(certfile=cert_file, keyfile=key_file)
    return context


def _assert_no_symlink_components(value: str | Path, label: str, *, allow_missing: bool = False) -> None:
    """Reject symlinks in every existing component of an absolute runtime path."""
    path = Path(value)
    if not path.is_absolute():
        raise RuntimeError(label + "_path_must_be_absolute")
    current = Path("/")
    for component in path.parts[1:]:
        current = current / component
        try:
            info = current.lstat()
        except FileNotFoundError:
            if allow_missing:
                continue
            raise RuntimeError(label + "_path_missing")
        except OSError as exc:
            raise RuntimeError(label + "_path_invalid") from exc
        if stat.S_ISLNK(info.st_mode):
            raise RuntimeError(label + "_symlink_invalid")


def validate_runtime_paths(db_path: str, cert_file: str, key_file: str, ca_file: str, *, create: bool = True) -> None:
    """Fail closed unless privileged runtime material is root-owned and private."""
    if os.geteuid() != 0:
        raise RuntimeError("agent_must_run_as_root")
    for value, label in ((cert_file, "server_certificate"), (key_file, "server_private_key"), (ca_file, "client_ca")):
        _assert_no_symlink_components(value, label)
        path = Path(value)
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise RuntimeError(label + "_permissions_invalid")
        for parent in path.parents:
            parent_info = parent.stat()
            if parent_info.st_uid != 0 or parent_info.st_mode & 0o022:
                raise RuntimeError(label + "_parent_permissions_invalid")
    key_mode = Path(key_file).stat().st_mode & 0o777
    if key_mode & 0o077:
        raise RuntimeError("server_private_key_permissions_invalid")
    db_file = Path(db_path)
    db_parent = db_file.parent
    _assert_no_symlink_components(db_parent, "database_directory", allow_missing=create)
    if create:
        db_parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    _assert_no_symlink_components(db_parent, "database_directory")
    if not db_parent.is_dir():
        raise RuntimeError("database_directory_missing")
    info = db_parent.stat()
    if info.st_uid != 0 or info.st_mode & 0o077:
        raise RuntimeError("database_directory_permissions_invalid")
    _assert_no_symlink_components(db_file, "database_file", allow_missing=True)
    if db_file.exists():
        db_info = db_file.stat()
        if not stat.S_ISREG(db_info.st_mode) or db_info.st_uid != 0 or db_info.st_mode & 0o077:
            raise RuntimeError("database_file_permissions_invalid")


class AgentHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False
    request_queue_size = 16
    max_connections = 16

    def __init__(self, server_address: tuple[str, int], handler_class: type[BaseHTTPRequestHandler]):
        self._connection_slots = threading.BoundedSemaphore(self.max_connections)
        super().__init__(server_address, handler_class)

    def process_request(self, request: Any, client_address: Any) -> None:
        if not self._connection_slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._connection_slots.release()
            raise

    def process_request_thread(self, request: Any, client_address: Any) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._connection_slots.release()

    def handle_error(self, request: Any, client_address: Any) -> None:
        # Missing/invalid client certificates are routine unauthenticated
        # connection failures; avoid dumping noisy TLS tracebacks to the journal.
        _, error, _ = sys.exc_info()
        if isinstance(error, ssl.SSLError):
            return
        super().handle_error(request, client_address)


def _reject_duplicate_json_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    value: dict[str, Any] = {}
    for key, item in pairs:
        if key in value:
            raise ValueError("duplicate_json_key")
        value[key] = item
    return value


class AgentHandler(BaseHTTPRequestHandler):
    server_version = "HIS-Agent"
    sys_version = ""

    def setup(self) -> None:
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, fmt: str, *args: Any) -> None:
        # Never log request bodies, query strings, client addresses, or headers.
        sys.stderr.write("his-agent: " + (fmt % args).split(" ")[0] + "\n")

    def _send(self, status: int, payload: dict[str, Any], retry_after: int | None = None) -> None:
        raw = _json_bytes(payload)
        self.send_response(status)
        if retry_after is not None:
            self.send_header("Retry-After", str(retry_after))
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def _authorized_client(self) -> bool:
        try:
            certificate = self.connection.getpeercert()
        except (AttributeError, ssl.SSLError):
            return False
        allowed = self.server.allowed_client_cns
        if callable(allowed):
            allowed = allowed()
        if not client_identity_allowed(certificate, set(allowed)):
            return False
        # Keyed by CN: only allowlisted clients ever get a bucket.
        self._client_key = ",".join(sorted(_client_common_names(certificate)))
        return True

    def _path(self) -> str:
        parsed = urlsplit(self.path)
        if parsed.query or parsed.fragment:
            raise ValueError("query_not_allowed")
        return parsed.path

    def _read_body(self, max_size: int = MAX_REQUEST_BYTES) -> bytes:
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
            raise ValueError("content_length_invalid")
        if self.headers.get("Transfer-Encoding") is not None:
            raise ValueError("transfer_encoding_not_supported")
        size = int(lengths[0])
        if size < 1 or size > max_size:
            raise ValueError("request_size_invalid")
        body = self.rfile.read(size)
        if len(body) != size:
            raise ValueError("request_body_incomplete")
        return body

    def _authorize(self) -> bool:
        if not self._authorized_client():
            self._send(403, {"error": "client_certificate_not_allowed"})
            return False
        limiter = getattr(self.server, "rate_limiter", None)
        if limiter is not None and not limiter.allow(self._client_key):
            self._send(429, {"error": "rate_limited"}, retry_after=5)
            return False
        return True

    def do_GET(self) -> None:
        if not self._authorize():
            return
        try:
            path = self._path()
        except ValueError as exc:
            self._send(400, {"error": str(exc)})
            return
        v2_match = re.fullmatch(r"/v2/operations/([0-9a-fA-F-]{36})", path)
        if v2_match:
            if not getattr(self.server, "v2_enabled", False):
                self._send(404, {"error": "not_found"})
                return
            try:
                operation_id = str(uuid.UUID(v2_match.group(1)))
                operation = self.server.v2_store.get(operation_id)
            except ValueError:
                self._send(404, {"error": "operation_not_found"})
                return
            except sqlite3.Error:
                self._send(503, {"error": "storage_unavailable"})
                return
            if operation is None:
                self._send(404, {"error": "operation_not_found"})
            else:
                self._send(200, operation)
            return
        if path == "/health":
            self._send(200, {"status": "ok", "protocolVersion": 1})
            return
        if path == "/capabilities":
            self._send(200, CAPABILITIES)
            return
        match = re.fullmatch(r"/jobs/([0-9a-fA-F-]{36})", path)
        if match:
            try:
                job_id = str(uuid.UUID(match.group(1)))
            except ValueError:
                self._send(404, {"error": "job_not_found"})
                return
            try:
                job = self.server.store.get(job_id)
            except sqlite3.Error:
                self._send(503, {"error": "storage_unavailable"})
                return
            if job is None:
                self._send(404, {"error": "job_not_found"})
            else:
                self._send(200, job)
            return
        self._send(404, {"error": "not_found"})

    def _post_v2_operation(self) -> None:
        content_types = self.headers.get_all("Content-Type", [])
        if len(content_types) != 1 or content_types[0].split(";", 1)[0].strip().lower() != "application/json":
            self._send(415, {"error": "content_type_unsupported"})
            return
        try:
            raw = self._read_body(max_size=MAX_MANIFEST_BYTES)
            manifest = json.loads(
                raw.decode("utf-8", errors="strict"),
                object_pairs_hook=_reject_duplicate_json_keys,
            )
            verify_signed_manifest(
                manifest,
                key_directory=self.server.v2_key_directory,
                expected_audience=self.server.v2_audience,
                required_uid=getattr(self.server, "v2_required_uid", 0),
            )
            operation, created = self.server.v2_store.accept(manifest, manifest_digest(manifest))
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            code = str(exc) if isinstance(exc, (ManifestVerificationError, OperationStoreError)) else "manifest_invalid"
            status = 409 if code in {"operation_id_reused", "manifest_nonce_reused", "operation_queue_full"} else 400
            self._send(status, {"error": code})
            return
        except sqlite3.Error:
            self._send(503, {"error": "storage_unavailable"})
            return
        self._send(202 if created else 200, operation)

    def _post_swag_preflight(self) -> None:
        if not getattr(self.server, "preflight_enabled", False):
            self._send(404, {"error": "not_found"})
            return
        content_types = self.headers.get_all("Content-Type", [])
        if len(content_types) != 1 or content_types[0].split(";", 1)[0].strip().lower() != "application/json":
            self._send(415, {"error": "content_type_unsupported"})
            return
        try:
            raw = self._read_body(max_size=MAX_MANIFEST_BYTES)
            manifest = json.loads(
                raw.decode("utf-8", errors="strict"),
                object_pairs_hook=_reject_duplicate_json_keys,
            )
            verify_signed_manifest(
                manifest,
                key_directory=self.server.v2_key_directory,
                expected_audience=self.server.v2_audience,
                required_uid=getattr(self.server, "v2_required_uid", 0),
            )
            if not isinstance(manifest, dict) or manifest.get("serviceId") != "swag" or manifest.get("operation") != "reconfigure":
                self._send(400, {"error": "preflight_operation_not_allowed"})
                return
            if manifest.get("target") != self.server.preflight_target:
                self._send(403, {"error": "preflight_target_mismatch"})
                return
            operation, created = self.server.v2_store.accept(manifest, manifest_digest(manifest))
            if not created and operation["status"] != "accepted":
                self._send(200 if operation["status"] in {"preflight_passed", "failed", "cancelled", "expired"} else 202, operation)
                return
            self.server.v2_store.queue(operation["operationId"])
            self.server.v2_store.claim_specific(operation["operationId"])
            claimed_manifest = self.server.v2_store.get_manifest_for_worker(operation["operationId"])
            if claimed_manifest is None:
                self._send(503, {"error": "preflight_state_unavailable"})
                return

            def cancel_requested() -> bool:
                current = self.server.v2_store.get(operation["operationId"])
                return current is None or current["status"] in {"cancel_requested", "cancelled", "reconciliation_required"}

            try:
                result = self.server.preflight_handler(claimed_manifest, cancel_requested)
            except Exception:
                result = {
                    "outcome": "failed",
                    "receipt": {
                        "effectState": "not_started",
                        "receiptCode": "preflight_internal_error",
                        "observedAt": datetime.now(timezone.utc).isoformat(),
                    },
                    "errorCode": "precondition_failed",
                }
            if (
                not isinstance(result, dict)
                or set(result) - {"outcome", "receipt", "errorCode"}
                or result.get("outcome") not in {"preflight_passed", "failed", "cancelled"}
            ):
                result = {
                    "outcome": "failed",
                    "receipt": {
                        "effectState": "not_started",
                        "receiptCode": "preflight_result_invalid",
                        "observedAt": datetime.now(timezone.utc).isoformat(),
                    },
                    "errorCode": "precondition_failed",
                }
            if cancel_requested() and result["outcome"] == "preflight_passed":
                result = {
                    "outcome": "cancelled",
                    "receipt": {
                        "effectState": "not_started",
                        "receiptCode": "preflight_cancelled",
                        "observedAt": datetime.now(timezone.utc).isoformat(),
                    },
                }
            try:
                completed = self.server.v2_store.finish(
                    operation["operationId"],
                    result["outcome"],
                    receipt=result["receipt"],
                    error_code=result.get("errorCode"),
                )
            except OperationStoreError:
                current = self.server.v2_store.get(operation["operationId"])
                if current is not None and current["status"] == "cancel_requested":
                    completed = self.server.v2_store.finish(
                        operation["operationId"],
                        "cancelled",
                        receipt={
                            "effectState": "not_started",
                            "receiptCode": "preflight_cancelled",
                            "observedAt": datetime.now(timezone.utc).isoformat(),
                        },
                    )
                else:
                    raise
            self._send(200, completed)
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            code = str(exc) if isinstance(exc, (ManifestVerificationError, OperationStoreError)) else "manifest_invalid"
            status = 409 if code in {"operation_id_reused", "manifest_nonce_reused", "operation_queue_full", "operation_transition_conflict", "operation_expired"} else 400
            self._send(status, {"error": code})
        except sqlite3.Error:
            self._send(503, {"error": "storage_unavailable"})

    def do_POST(self) -> None:
        if not self._authorize():
            return
        try:
            path = self._path()
        except ValueError as exc:
            self._send(400, {"error": str(exc)})
            return
        cancel_match = re.fullmatch(r"/v2/operations/([0-9a-fA-F-]{36})/cancel", path)
        if cancel_match:
            if not getattr(self.server, "v2_enabled", False):
                self._send(404, {"error": "not_found"})
                return
            lengths = self.headers.get_all("Content-Length", [])
            if self.headers.get("Transfer-Encoding") is not None or len(lengths) > 1 or (lengths and lengths[0] != "0"):
                self._send(400, {"error": "cancel_body_not_allowed"})
                return
            try:
                operation_id = str(uuid.UUID(cancel_match.group(1)))
                operation = self.server.v2_store.request_cancel(operation_id)
            except OperationStoreError as exc:
                status = 404 if str(exc) == "operation_not_found" else 409
                self._send(status, {"error": str(exc)})
                return
            except ValueError:
                self._send(404, {"error": "operation_not_found"})
                return
            except sqlite3.Error:
                self._send(503, {"error": "storage_unavailable"})
                return
            self._send(200, operation)
            return
        if path == "/v2/preflight/swag/reconfigure":
            if not getattr(self.server, "preflight_enabled", False):
                self._send(404, {"error": "not_found"})
                return
            self._post_swag_preflight()
            return
        if path == "/v2/operations":
            if not getattr(self.server, "v2_enabled", False):
                self._send(404, {"error": "not_found"})
                return
            self._post_v2_operation()
            return
        if path != "/jobs":
            self._send(404, {"error": "not_found"})
            return
        content_types = self.headers.get_all("Content-Type", [])
        if len(content_types) != 1 or content_types[0].split(";", 1)[0].strip().lower() != "application/json":
            self._send(415, {"error": "content_type_unsupported"})
            return
        try:
            raw = self._read_body()
            request, digest = parse_remote_request(raw)
            job, created = self.server.store.enqueue(request, digest, to_dispatch_payload(request))
        except ProtocolError as exc:
            self._send(400, {"error": str(exc)})
            return
        except sqlite3.Error:
            self._send(503, {"error": "storage_unavailable"})
            return
        except (ValueError, OSError) as exc:
            code = str(exc) if str(exc).isidentifier() else "request_invalid"
            status = 409 if code in {"request_id_reused", "queue_full"} else 400
            self._send(status, {"error": code})
            return
        self._send(202 if created else 200, job)


class JobWorker(threading.Thread):
    def __init__(self, store: JobStore, dispatch_fn: Callable[[bytes], dict[str, Any]], index: int = 0):
        super().__init__(name="his-agent-job-worker-%d" % index, daemon=True)
        self.store = store
        self.dispatch_fn = dispatch_fn
        self.stopping = threading.Event()

    def run(self) -> None:
        while not self.stopping.is_set():
            try:
                job = self.store.claim_next()
            except sqlite3.Error:
                self.stopping.wait(1)
                continue
            if job is None:
                self.stopping.wait(0.25)
                continue
            try:
                result = self.dispatch_fn(job["dispatch_payload"].encode("utf-8"))
            except Exception:
                # Do not persist exception text, paths, command output, or secrets.
                self._complete_with_retry(job["job_id"], error="status_probe_failed")
            else:
                self._complete_with_retry(job["job_id"], result=result)

    def _complete_with_retry(self, job_id: str, **outcome: Any) -> None:
        """Retry a few times; a job that still cannot be completed is requeued
        by JobStore.claim_next once it has been 'running' for too long."""
        for _ in range(3):
            try:
                self.store.complete(job_id, **outcome)
                return
            except sqlite3.Error:
                if self.stopping.wait(1):
                    return

    def stop(self) -> None:
        self.stopping.set()


def load_config(*, create: bool = True) -> dict[str, Any]:
    """Validate the whole configuration without opening any socket or starting anything."""
    bind = os.environ.get("HIS_AGENT_BIND", "127.0.0.1")
    port_text = os.environ.get("HIS_AGENT_PORT", "9443")
    allowed = {
        item.strip()
        for item in os.environ.get("HIS_ALLOWED_CLIENT_CN", "").split(",")
        if item.strip()
    }
    cn_file = os.environ.get("HIS_ALLOWED_CLIENT_CN_FILE", "").strip() or None
    clients = AllowedClients(allowed, cn_file)
    if not clients() or any(len(item) > 128 for item in allowed):
        raise RuntimeError("allowed_client_cn_required")
    try:
        worker_count = int(os.environ.get("HIS_AGENT_WORKERS", "3"))
        rate_limit = int(os.environ.get("HIS_AGENT_RATE_LIMIT_PER_MINUTE", "120"))
    except ValueError as exc:
        raise RuntimeError("configuration_invalid") from exc
    if not 1 <= worker_count <= 8:
        raise RuntimeError("workers_invalid")
    if not 0 <= rate_limit <= 6000:
        raise RuntimeError("rate_limit_invalid")
    v2_enabled_text = os.environ.get("HIS_AGENT_V2_ENABLED", "0")
    if v2_enabled_text not in {"0", "1"}:
        raise RuntimeError("v2_enabled_invalid")
    v2_enabled = v2_enabled_text == "1"
    preflight_enabled_text = os.environ.get("HIS_AGENT_V2_PREFLIGHT_ENABLED", "0")
    if preflight_enabled_text not in {"0", "1"}:
        raise RuntimeError("v2_preflight_enabled_invalid")
    preflight_enabled = preflight_enabled_text == "1"
    if preflight_enabled and not v2_enabled:
        raise RuntimeError("v2_preflight_requires_v2")
    preflight_target_path = os.environ.get("HIS_AGENT_PREFLIGHT_TARGET_FILE", DEFAULT_TARGET_PATH)
    v2_instance_id = os.environ.get("HIS_AGENT_INSTANCE_ID", "").strip()
    v2_key_directory = os.environ.get("HIS_AGENT_SIGNING_KEYS_DIR", "/etc/his-agent/keys")
    if v2_enabled and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", v2_instance_id):
        raise RuntimeError("v2_instance_id_required")

    if v2_enabled:
        try:
            validate_key_directory(v2_key_directory, required_uid=0)
        except ManifestVerificationError as exc:
            raise RuntimeError("v2_signing_keyring_invalid") from exc
    preflight_target = None
    if preflight_enabled:
        try:
            preflight_target = load_preflight_target(preflight_target_path, required_uid=0)
        except ValueError as exc:
            raise RuntimeError("v2_preflight_target_invalid") from exc

    try:
        port = int(port_text)
    except ValueError as exc:
        raise RuntimeError("port_invalid") from exc
    if not 1 <= port <= 65535:
        raise RuntimeError("port_invalid")

    db_path = os.environ.get("HIS_AGENT_DB", DEFAULT_DB)
    cert = os.environ.get("HIS_AGENT_CERT", DEFAULT_CERT)
    key = os.environ.get("HIS_AGENT_KEY", DEFAULT_KEY)
    ca = os.environ.get("HIS_AGENT_CLIENT_CA", DEFAULT_CA)
    validate_runtime_paths(db_path, cert, key, ca, create=create)
    context = build_tls_context(ca, cert, key)
    return {
        "bind": bind, "port": port, "clients": clients, "worker_count": worker_count,
        "rate_limit": rate_limit, "v2_enabled": v2_enabled, "preflight_enabled": preflight_enabled,
        "preflight_target": preflight_target, "v2_instance_id": v2_instance_id,
        "v2_key_directory": v2_key_directory, "db_path": db_path, "context": context,
    }


def check_config() -> int:
    """Dry run: no port, no certificate generation, no file or service change."""
    load_config(create=False)
    sys.stdout.write("his-agent: configuration_ok\n")
    return 0


def serve() -> int:
    config = load_config()
    bind, port, clients = config["bind"], config["port"], config["clients"]
    worker_count, rate_limit, context = config["worker_count"], config["rate_limit"], config["context"]
    v2_enabled, preflight_enabled = config["v2_enabled"], config["preflight_enabled"]
    preflight_target, v2_instance_id = config["preflight_target"], config["v2_instance_id"]
    v2_key_directory, db_path = config["v2_key_directory"], config["db_path"]
    os.umask(0o077)

    from dispatch import dispatch
    store = JobStore(db_path)
    v2_store = OperationStore(db_path) if v2_enabled else None
    os.chmod(db_path, 0o600)
    workers = [JobWorker(store, dispatch, index) for index in range(worker_count)]
    server = AgentHTTPServer((bind, port), AgentHandler)
    server.allowed_client_cns = clients
    server.rate_limiter = RateLimiter(rate_limit) if rate_limit else None
    server.store = store
    server.v2_enabled = v2_enabled
    server.v2_store = v2_store
    server.v2_key_directory = v2_key_directory
    server.v2_audience = v2_instance_id
    server.v2_required_uid = 0
    server.preflight_enabled = preflight_enabled
    server.preflight_target = preflight_target
    server.preflight_handler = build_swag_reconfigure_preflight(preflight_target) if preflight_target is not None else None
    server.socket = context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
    for worker in workers:
        worker.start()
    try:
        server.serve_forever(poll_interval=0.25)
    finally:
        server.shutdown()
        server.server_close()
        for worker in workers:
            worker.stop()
        for worker in workers:
            worker.join(timeout=5)
    return 0


if __name__ == "__main__":
    try:
        if sys.argv[1:] not in ([], ["--check-config"]):
            raise RuntimeError("arguments_invalid")
        raise SystemExit(check_config() if sys.argv[1:] else serve())
    except (OSError, RuntimeError, ssl.SSLError) as exc:
        sys.stderr.write("his-agent: startup_failed:" + (str(exc) if str(exc).isidentifier() else "configuration_invalid") + "\n")
        raise SystemExit(1)
