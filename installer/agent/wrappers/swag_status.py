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
MAX_GENERIC_CERTIFICATES = 16
MAX_CERTIFICATE_PATHS_OUTPUT_BYTES = 8192
MAX_CERTIFICATE_NAMES = 4
MAX_DNS_LOOKUPS = 12
MAX_DNS_OUTPUT_BYTES = 2048
CERT_EXPIRING_DAYS = 30
DOMAIN_PATTERN = re.compile(r"(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:[.](?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))+$")
CERT_PATH_PATTERN = re.compile(r"^/config/etc/letsencrypt/live/([A-Za-z0-9.-]{1,253})/fullchain[.]pem$|^/config/keys/letsencrypt/fullchain[.]pem$")


class ProbeError(Exception):
    pass


def run_fixed(argv: list[str], max_output_bytes: int | None = None, timeout_seconds: float | None = None, return_exit_code: bool = False) -> str | tuple[str, int]:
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
        if code != 0 and not return_exit_code:
            raise ProbeError("probe_command_failed")
        decoded = output.decode("utf-8", errors="strict").strip()
        return (decoded, code) if return_exit_code else decoded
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


ROUTE_SOURCE_SERVICE_MAP = {
    "cloud.conf": "docker",
    "sync.conf": "docker",
    "photos.conf": "docker",
    "media.conf": "docker",
    "homeassistant.conf": "docker",
    "kuma.conf": "monitor",
    "ai.conf": "ai",
    "proxui.conf": "proxui",
    "portal.conf": "portal",
}


def parse_nginx_inventory(config_dump: str) -> tuple[list[str], list[tuple[str, str]], list[dict]]:
    """Extract hostnames, allowlisted certificate paths and conservative route ownership."""
    domains: set[str] = set()
    certificates: set[tuple[str, str]] = set()
    route_owners: dict[str, set[str | None]] = {}
    route_sources: dict[str, set[str | None]] = {}
    ssl_sources: set[str] = set()
    current_source: str | None = None
    for line in config_dump.splitlines():
        source_match = re.match(r"^# configuration file (/config/nginx/site-confs/[^/:]+):$", line)
        if source_match:
            current_source = source_match.group(1).rsplit("/", 1)[-1]
        elif line.startswith("# configuration file "):
            current_source = None
        if current_source and re.match(r"^\s*include\s+/config/nginx/ssl[.]conf;", line):
            ssl_sources.add(current_source)
        server_match = re.match(r"^\s*server_name\s+([^;]+);", line)
        if server_match:
            service_id = ROUTE_SOURCE_SERVICE_MAP.get(current_source or "")
            if current_source and re.fullmatch(r"webapp-[A-Za-z0-9_-]{1,48}\.conf", current_source):
                service_id = "webapps"
            for candidate in server_match.group(1).split():
                candidate = candidate.rstrip(".")
                wildcard = candidate.startswith("*.")
                hostname = candidate[2:] if wildcard else candidate
                if DOMAIN_PATTERN.fullmatch(hostname):
                    normalized = ("*." if wildcard else "") + hostname.lower()
                    domains.add(normalized)
                    owners = route_owners.setdefault(normalized, set())
                    owners.add(service_id)
                    route_sources.setdefault(normalized, set()).add(current_source)
        cert_match = re.match(r"^\s*ssl_certificate\s+([^;]+);", line)
        if cert_match:
            path = cert_match.group(1).strip()
            path_match = CERT_PATH_PATTERN.fullmatch(path)
            if path_match:
                certificates.add(((path_match.group(1) or "default").lower(), path))
    domain_list = sorted(domains)[:MAX_ROUTE_DOMAINS]
    routes = [
        {
            "domain": domain,
            "serviceId": next(iter(route_owners[domain])) if len(route_owners.get(domain, set())) == 1 else None,
            "sslConfigured": bool(route_sources.get(domain)) and all(source is not None and source in ssl_sources for source in route_sources[domain]),
        }
        for domain in domain_list
    ]
    return domain_list, sorted(certificates)[:MAX_CERTIFICATES], routes


def certificate_covers(route_domain: str, san_domain: str) -> bool:
    if route_domain.startswith("*."):
        return route_domain == san_domain
    if san_domain.startswith("*."):
        suffix = san_domain[1:]
        return route_domain.endswith(suffix) and route_domain.count(".") == san_domain.count(".")
    return route_domain == san_domain



def unreferenced_certificate_paths(referenced_paths: list[tuple[str, str]]) -> tuple[list[tuple[str, str]], bool]:
    """List bounded Let's Encrypt live certificates not referenced by nginx -T."""
    output = run_fixed([
        "/usr/sbin/pct", "exec", CT_ID, "--",
        "/usr/bin/docker", "exec", "swag", "find",
        "/config/etc/letsencrypt/live", "-mindepth", "2", "-maxdepth", "2",
        "-name", "fullchain.pem", "-print",
    ], max_output_bytes=MAX_CERTIFICATE_PATHS_OUTPUT_BYTES, timeout_seconds=2)
    referenced = {path for _name, path in referenced_paths}
    discovered: set[tuple[str, str]] = set()
    partial = False
    for line in output.splitlines():
        path = line.strip()
        match = CERT_PATH_PATTERN.fullmatch(path)
        if not match:
            partial = True
            continue
        if path in referenced:
            continue
        name = (match.group(1) or "default").lower()
        if name != "default" and not DOMAIN_PATTERN.fullmatch(name):
            partial = True
            continue
        discovered.add((name, path))
    ordered = sorted(discovered)
    truncated = len(ordered) > MAX_GENERIC_CERTIFICATES
    return ordered[:MAX_GENERIC_CERTIFICATES], partial or truncated


def certificate_inventory(certificates: list[tuple[str, str]]) -> tuple[list[dict], bool]:
    results = []
    partial = False
    now = datetime.now(timezone.utc)
    for name, path in certificates:
        try:
            output = run_fixed([
                "/usr/sbin/pct", "exec", CT_ID, "--",
                "/usr/bin/docker", "exec", "swag", "openssl",
                "x509", "-enddate", "-ext", "subjectAltName", "-noout", "-in", path,
            ], max_output_bytes=4096, timeout_seconds=2)
            expiry_line = next((line for line in output.splitlines() if line.startswith("notAfter=")), "")
            if not expiry_line:
                raise ProbeError("certificate_expiry_unrecognized")
            expiry = datetime.strptime(expiry_line.removeprefix("notAfter=").strip(), "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
            san_names = []
            for candidate in re.findall(r"DNS:([A-Za-z0-9*.-]{1,253})", output):
                wildcard = candidate.startswith("*.")
                hostname = candidate[2:] if wildcard else candidate
                if DOMAIN_PATTERN.fullmatch(hostname):
                    normalized = ("*." if wildcard else "") + hostname.lower()
                    if normalized not in san_names:
                        san_names.append(normalized)
            names_truncated = len(san_names) > MAX_CERTIFICATE_NAMES
            san_names = sorted(san_names)[:MAX_CERTIFICATE_NAMES]
            if names_truncated:
                partial = True
            days_left = math.floor((expiry - now).total_seconds() / 86400)
            state = "expired" if days_left < 0 else "expiring_soon" if days_left <= CERT_EXPIRING_DAYS else "valid"
            results.append({"name": name, "expiresAt": expiry.isoformat(), "state": state, "domains": san_names})
        except (ProbeError, ValueError):
            partial = True
            results.append({"name": name, "expiresAt": None, "state": "unknown", "domains": []})
    return results, partial


def resolve_route_domain(domain: str) -> str:
    """Check a validated route name through the Proxmox host resolver.

    Only the resolution state is returned; resolved addresses are deliberately
    discarded. A wildcard or resolver/tool failure remains unknown.
    """
    if domain.startswith("*.") or not DOMAIN_PATTERN.fullmatch(domain):
        return "unknown"
    try:
        result = run_fixed(
            ["/usr/bin/getent", "ahosts", domain],
            max_output_bytes=MAX_DNS_OUTPUT_BYTES,
            timeout_seconds=1.5,
            return_exit_code=True,
        )
        if not isinstance(result, tuple):
            return "unknown"
        output, code = result
        if code == 0 and output:
            return "resolved"
        if code == 2:
            return "unresolved"
        return "unknown"
    except ProbeError:
        return "unknown"


def observe_route_dns(routes: list[dict]) -> tuple[list[dict], bool]:
    observed = []
    incomplete = False
    lookups = 0
    for route in routes:
        item = dict(route)
        if lookups >= MAX_DNS_LOOKUPS or item["domain"].startswith("*."):
            item["dnsStatus"] = "unknown"
            incomplete = True
        else:
            item["dnsStatus"] = resolve_route_domain(item["domain"])
            lookups += 1
            if item["dnsStatus"] != "resolved":
                incomplete = True
        observed.append(item)
    return observed, incomplete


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
            domains, cert_paths, routes = parse_nginx_inventory(config_dump)
            routes, dns_partial = observe_route_dns(routes)
            certificates, cert_partial = certificate_inventory(cert_paths)
            generic_certificates: list[dict] = []
            generic_status = "unavailable"
            generic_truncated = False
            try:
                generic_paths, generic_truncated = unreferenced_certificate_paths(cert_paths)
                generic_certificates, generic_cert_partial = certificate_inventory(generic_paths)
                generic_status = "partial" if generic_truncated or generic_cert_partial else "complete"
            except ProbeError:
                generic_status = "unavailable"
            truncated = len(domains) == MAX_ROUTE_DOMAINS or len(cert_paths) == MAX_CERTIFICATES
            if len(cert_paths) == 1 and len(certificates) == 1 and not cert_partial and certificates[0]["domains"]:
                san_domains = certificates[0]["domains"]
                for route in routes:
                    ssl_configured = route.pop("sslConfigured", False)
                    route["certificateCoverage"] = "covered" if ssl_configured and any(certificate_covers(route["domain"], san) for san in san_domains) else "not_covered" if ssl_configured else "unknown"
            else:
                for route in routes:
                    route.pop("sslConfigured", None)
                    route["certificateCoverage"] = "unknown"
            route_partial = any(route["serviceId"] is None or route["certificateCoverage"] == "unknown" for route in routes)
            result["routeInventory"] = {
                "status": "partial" if cert_partial or truncated or route_partial or dns_partial or generic_status != "complete" else "complete",
                "domains": domains,
                "routes": routes,
                "certificates": certificates,
                "unreferencedCertificatesStatus": generic_status,
                "unreferencedCertificates": generic_certificates,
            }
        except ProbeError as exc:
            result["routeInventory"] = {
                "status": "unavailable",
                "domains": [],
                "routes": [],
                "certificates": [],
                "unreferencedCertificatesStatus": "unavailable",
                "unreferencedCertificates": [],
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
