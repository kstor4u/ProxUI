#!/usr/bin/env python3
"""Fixed, read-only SWAG status probe for CT 101."""
from __future__ import annotations

import re
import json
import os
import selectors
import subprocess
import sys
import time
import math
from datetime import datetime, timezone

CT_ID = os.environ.get("HIS_GUEST_ID", "101")
if not re.fullmatch(r"[1-9][0-9]{2,8}", CT_ID):
    raise SystemExit(2)
TIMEOUT_SECONDS = 6
MAX_OUTPUT_BYTES = 1024
MAX_NGINX_CONFIG_BYTES = 65536
MAX_ROUTE_DOMAINS = 64
MAX_CERTIFICATES = 8
CERT_EXPIRING_DAYS = 30
DOMAIN_PATTERN = re.compile(r"(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:[.](?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))+$")
CERT_PATH_PATTERN = re.compile(r"^/config/etc/letsencrypt/live/([A-Za-z0-9.-]{1,253})/fullchain[.]pem$|^/config/keys/letsencrypt/fullchain[.]pem$")


class ProbeError(Exception):
    pass


def run_fixed(argv: list[str], max_output_bytes: int | None = None, timeout_seconds: float | None = None) -> str:
    if max_output_bytes is None:
        max_output_bytes = MAX_OUTPUT_BYTES
    if timeout_seconds is None:
        timeout_seconds = TIMEOUT_SECONDS
    process = None
    selector = selectors.DefaultSelector()
    output = bytearray()
    deadline = time.monotonic() + timeout_seconds
    try:
        process = subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            shell=False,
            env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C"},
            close_fds=True,
            start_new_session=True,
        )
        assert process.stdout is not None
        os.set_blocking(process.stdout.fileno(), False)
        selector.register(process.stdout, selectors.EVENT_READ)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not selector.select(remaining):
                raise ProbeError("probe_timeout")
            chunk = os.read(process.stdout.fileno(), min(512, max_output_bytes + 1 - len(output)))
            if not chunk:
                break
            output.extend(chunk)
            if len(output) > max_output_bytes:
                raise ProbeError("probe_output_too_large")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ProbeError("probe_timeout")
        try:
            code = process.wait(timeout=remaining)
        except subprocess.TimeoutExpired as exc:
            raise ProbeError("probe_timeout") from exc
        if code != 0:
            raise ProbeError("probe_command_failed")
        return output.decode("utf-8", errors="strict").strip()
    except ProbeError:
        raise
    except (OSError, UnicodeDecodeError) as exc:
        raise ProbeError("probe_command_failed") from exc
    finally:
        selector.close()
        if process is not None:
            if process.poll() is None:
                try:
                    import signal
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            try:
                process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                pass
            if process.stdout is not None:
                process.stdout.close()


def parse_nginx_inventory(config_dump: str) -> tuple[list[str], list[tuple[str, str]]]:
    """Extract only public hostnames and allowlisted SWAG certificate paths."""
    domains: set[str] = set()
    certificates: set[tuple[str, str]] = set()
    for line in config_dump.splitlines():
        server_match = re.match(r"^\s*server_name\s+([^;]+);", line)
        if server_match:
            for candidate in server_match.group(1).split():
                candidate = candidate.rstrip(".")
                wildcard = candidate.startswith("*.")
                hostname = candidate[2:] if wildcard else candidate
                if DOMAIN_PATTERN.fullmatch(hostname):
                    domains.add(("*." if wildcard else "") + hostname.lower())
        cert_match = re.match(r"^\s*ssl_certificate\s+([^;]+);", line)
        if cert_match:
            path = cert_match.group(1).strip()
            path_match = CERT_PATH_PATTERN.fullmatch(path)
            if path_match:
                certificates.add(((path_match.group(1) or "default").lower(), path))
    return sorted(domains)[:MAX_ROUTE_DOMAINS], sorted(certificates)[:MAX_CERTIFICATES]


def certificate_inventory(certificates: list[tuple[str, str]]) -> tuple[list[dict], bool]:
    results = []
    partial = False
    now = datetime.now(timezone.utc)
    for name, path in certificates:
        try:
            output = run_fixed([
                "/usr/sbin/pct", "exec", CT_ID, "--",
                "/usr/bin/docker", "exec", "swag", "openssl",
                "x509", "-enddate", "-noout", "-in", path,
            ], max_output_bytes=512, timeout_seconds=2)
            if not output.startswith("notAfter="):
                raise ProbeError("certificate_expiry_unrecognized")
            expiry = datetime.strptime(output.removeprefix("notAfter=").strip(), "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
            days_left = math.floor((expiry - now).total_seconds() / 86400)
            state = "expired" if days_left < 0 else "expiring_soon" if days_left <= CERT_EXPIRING_DAYS else "valid"
            results.append({"name": name, "expiresAt": expiry.isoformat(), "state": state})
        except (ProbeError, ValueError):
            partial = True
            results.append({"name": name, "expiresAt": None, "state": "unknown"})
    return results, partial


def probe() -> dict:
    status = run_fixed(["/usr/sbin/pct", "status", CT_ID])
    if status == "status: stopped":
        state = "stopped"
    elif status == "status: running":
        container = run_fixed([
            "/usr/sbin/pct", "exec", CT_ID, "--",
            "/usr/bin/docker", "inspect", "--format", "{{.State.Status}}", "swag",
        ])
        if container == "running":
            state = "running"
        elif container in {"created", "restarting", "paused", "exited", "dead"}:
            state = "degraded"
        else:
            raise ProbeError("container_state_unrecognized")
    else:
        raise ProbeError("guest_status_unrecognized")

    result = {
        "schemaVersion": 1,
        "serviceId": "swag",
        "operation": "status",
        "guestId": int(CT_ID),
        "state": state,
        "components": [{"name": "swag", "state": state}] if status == "status: running" else [],
        "observedAt": datetime.now(timezone.utc).isoformat(),
    }
    if state == "running":
        try:
            config_dump = run_fixed([
                "/usr/sbin/pct", "exec", CT_ID, "--",
                "/usr/bin/docker", "exec", "swag", "nginx", "-T",
            ], max_output_bytes=MAX_NGINX_CONFIG_BYTES)
            domains, cert_paths = parse_nginx_inventory(config_dump)
            certificates, cert_partial = certificate_inventory(cert_paths)
            truncated = len(domains) == MAX_ROUTE_DOMAINS or len(cert_paths) == MAX_CERTIFICATES
            result["routeInventory"] = {
                "status": "partial" if cert_partial or truncated else "complete",
                "domains": domains,
                "certificates": certificates,
            }
        except ProbeError as exc:
            result["routeInventory"] = {
                "status": "unavailable",
                "domains": [],
                "certificates": [],
                "error": str(exc),
            }
    return result


def main() -> int:
    if len(sys.argv) != 1:
        print("arguments_not_supported", file=sys.stderr)
        return 2
    try:
        result = probe()
    except ProbeError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(json.dumps(result, separators=(",", ":"), sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
)


class ProbeError(Exception):
    pass


def run_fixed(argv: list[str]) -> str:
    process = None
    selector = selectors.DefaultSelector()
    output = bytearray()
    deadline = time.monotonic() + TIMEOUT_SECONDS
    try:
        process = subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            shell=False,
            env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C"},
            close_fds=True,
            start_new_session=True,
        )
        assert process.stdout is not None
        os.set_blocking(process.stdout.fileno(), False)
        selector.register(process.stdout, selectors.EVENT_READ)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not selector.select(remaining):
                raise ProbeError("probe_timeout")
            chunk = os.read(process.stdout.fileno(), min(512, MAX_OUTPUT_BYTES + 1 - len(output)))
            if not chunk:
                break
            output.extend(chunk)
            if len(output) > MAX_OUTPUT_BYTES:
                raise ProbeError("probe_output_too_large")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ProbeError("probe_timeout")
        try:
            code = process.wait(timeout=remaining)
        except subprocess.TimeoutExpired as exc:
            raise ProbeError("probe_timeout") from exc
        if code != 0:
            raise ProbeError("probe_command_failed")
        return output.decode("utf-8", errors="strict").strip()
    except ProbeError:
        raise
    except (OSError, UnicodeDecodeError) as exc:
        raise ProbeError("probe_command_failed") from exc
    finally:
        selector.close()
        if process is not None:
            if process.poll() is None:
                try:
                    import signal
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            try:
                process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                pass
            if process.stdout is not None:
                process.stdout.close()


def probe() -> dict:
    status = run_fixed(["/usr/sbin/pct", "status", CT_ID])
    if status == "status: stopped":
        state = "stopped"
    elif status == "status: running":
        container = run_fixed([
            "/usr/sbin/pct", "exec", CT_ID, "--",
            "/usr/bin/docker", "inspect", "--format", "{{.State.Status}}", "swag",
        ])
        if container == "running":
            state = "running"
        elif container in {"created", "restarting", "paused", "exited", "dead"}:
            state = "degraded"
        else:
            raise ProbeError("container_state_unrecognized")
    else:
        raise ProbeError("guest_status_unrecognized")

    return {
        "schemaVersion": 1,
        "serviceId": "swag",
        "operation": "status",
        "guestId": int(CT_ID),
        "state": state,
        "components": [{"name": "swag", "state": state}] if status == "status: running" else [],
        "observedAt": datetime.now(timezone.utc).isoformat(),
    }


def main() -> int:
    if len(sys.argv) != 1:
        print("arguments_not_supported", file=sys.stderr)
        return 2
    try:
        result = probe()
    except ProbeError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(json.dumps(result, separators=(",", ":"), sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
)


class ProbeError(Exception):
    pass


def run_fixed(argv: list[str]) -> str:
    process = None
    selector = selectors.DefaultSelector()
    output = bytearray()
    deadline = time.monotonic() + TIMEOUT_SECONDS
    try:
        process = subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            shell=False,
            env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C"},
            close_fds=True,
            start_new_session=True,
        )
        assert process.stdout is not None
        os.set_blocking(process.stdout.fileno(), False)
        selector.register(process.stdout, selectors.EVENT_READ)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not selector.select(remaining):
                raise ProbeError("probe_timeout")
            chunk = os.read(process.stdout.fileno(), min(512, MAX_OUTPUT_BYTES + 1 - len(output)))
            if not chunk:
                break
            output.extend(chunk)
            if len(output) > MAX_OUTPUT_BYTES:
                raise ProbeError("probe_output_too_large")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ProbeError("probe_timeout")
        try:
            code = process.wait(timeout=remaining)
        except subprocess.TimeoutExpired as exc:
            raise ProbeError("probe_timeout") from exc
        if code != 0:
            raise ProbeError("probe_command_failed")
        return output.decode("utf-8", errors="strict").strip()
    except ProbeError:
        raise
    except (OSError, UnicodeDecodeError) as exc:
        raise ProbeError("probe_command_failed") from exc
    finally:
        selector.close()
        if process is not None:
            if process.poll() is None:
                try:
                    import signal
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            try:
                process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                pass
            if process.stdout is not None:
                process.stdout.close()


def probe() -> dict:
    status = run_fixed(["/usr/sbin/pct", "status", CT_ID])
    if status == "status: stopped":
        state = "stopped"
    elif status == "status: running":
        container = run_fixed([
            "/usr/sbin/pct", "exec", CT_ID, "--",
            "/usr/bin/docker", "inspect", "--format", "{{.State.Status}}", "swag",
        ])
        if container == "running":
            state = "running"
        elif container in {"created", "restarting", "paused", "exited", "dead"}:
            state = "degraded"
        else:
            raise ProbeError("container_state_unrecognized")
    else:
        raise ProbeError("guest_status_unrecognized")

    return {
        "schemaVersion": 1,
        "serviceId": "swag",
        "operation": "status",
        "guestId": int(CT_ID),
        "state": state,
        "components": [{"name": "swag", "state": state}] if status == "status: running" else [],
        "observedAt": datetime.now(timezone.utc).isoformat(),
    }


def main() -> int:
    if len(sys.argv) != 1:
        print("arguments_not_supported", file=sys.stderr)
        return 2
    try:
        result = probe()
    except ProbeError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(json.dumps(result, separators=(",", ":"), sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
