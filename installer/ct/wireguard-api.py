#!/usr/bin/env python3
"""Narrow ProxUI control API for the homelab WireGuard server.

Only the ProxUI CT address and a 256-bit bearer token are accepted. The API
exposes fixed peer operations; it never accepts commands, paths or shell text.
"""
from __future__ import annotations

import hmac
import ipaddress
import json
import os
import re
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

BIND = os.environ.get("WG_API_BIND", "0.0.0.0")
PORT = int(os.environ.get("WG_API_PORT", "8765"))
TOKEN = os.environ.get("WG_API_TOKEN", "")
ALLOWED_IP = os.environ.get("WG_API_ALLOWED_IP", "")
CLI = "/usr/local/sbin/wg-homelab"
CLIENTS = Path("/etc/wireguard/clients")
PEERS = Path("/etc/wireguard/peers.list")
NAME = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
PROFILES = {"lan", "backup", "internet", "tor"}
MAX_BODY = 4096


def configured() -> bool:
    try:
        ipaddress.ip_address(ALLOWED_IP)
    except ValueError:
        return False
    return bool(re.fullmatch(r"[a-f0-9]{64}", TOKEN))


def authorized(handler: BaseHTTPRequestHandler) -> bool:
    supplied = handler.headers.get("X-WG-Management-Token", "")
    try:
        peer = str(ipaddress.ip_address(handler.client_address[0]))
    except ValueError:
        return False
    return peer == ALLOWED_IP and len(supplied) == len(TOKEN) and hmac.compare_digest(supplied, TOKEN)


def read_json(handler: BaseHTTPRequestHandler) -> dict:
    length = handler.headers.get("Content-Length", "")
    if not re.fullmatch(r"[1-9][0-9]{0,3}", length) or int(length) > MAX_BODY:
        raise ValueError("invalid_body_size")
    raw = handler.rfile.read(int(length))
    if len(raw) != int(length):
        raise ValueError("invalid_body_size")
    value = json.loads(raw.decode("utf-8", errors="strict"))
    if not isinstance(value, dict):
        raise ValueError("invalid_body")
    return value


def run_cli(*args: str) -> None:
    result = subprocess.run(
        [CLI, *args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, shell=False, timeout=30, check=False,
        env={"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C"},
    )
    if result.returncode != 0:
        raise RuntimeError("wireguard_operation_failed")


def peer_list() -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    if not PEERS.exists():
        return result
    for line in PEERS.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) != 5 or not NAME.fullmatch(parts[0]) or parts[1] not in PROFILES:
            continue
        result.append({"name": parts[0], "profile": parts[1], "address": parts[2], "exit": parts[4]})
    return result


class Handler(BaseHTTPRequestHandler):
    server_version = "ProxUI-WireGuard/1"
    sys_version = ""

    def log_message(self, _format: str, *args: object) -> None:
        # Never log headers, bodies, keys or config material.
        return

    def send_json(self, status: int, value: object) -> None:
        raw = json.dumps(value, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.end_headers()
        self.wfile.write(raw)

    def send_text(self, status: int, value: str) -> None:
        raw = value.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        if not configured():
            self.send_json(503, {"error": "manager_not_configured"})
            return
        if not authorized(self):
            self.send_json(403, {"error": "forbidden"})
            return
        path = urlsplit(self.path).path
        if path == "/v1/peers":
            self.send_json(200, {"peers": peer_list()})
            return
        match = re.fullmatch(r"/v1/peers/([a-z0-9][a-z0-9_-]{0,31})/config", path)
        if match:
            name = match.group(1)
            config = CLIENTS / (name + ".conf")
            if not config.is_file() or config.is_symlink():
                self.send_json(404, {"error": "peer_not_found"})
                return
            self.send_text(200, config.read_text(encoding="utf-8"))
            return
        self.send_json(404, {"error": "not_found"})

    def do_POST(self) -> None:
        if not configured():
            self.send_json(503, {"error": "manager_not_configured"})
            return
        if not authorized(self):
            self.send_json(403, {"error": "forbidden"})
            return
        if urlsplit(self.path).path != "/v1/peers":
            self.send_json(404, {"error": "not_found"})
            return
        try:
            body = read_json(self)
            if set(body) != {"name", "profile"}:
                raise ValueError("invalid_fields")
            name, profile = body["name"], body["profile"]
            if not isinstance(name, str) or not NAME.fullmatch(name):
                raise ValueError("invalid_name")
            if not isinstance(profile, str) or profile not in PROFILES:
                raise ValueError("invalid_profile")
            if any(peer["name"] == name for peer in peer_list()):
                self.send_json(409, {"error": "peer_exists"})
                return
            run_cli("add", name, profile)
            config = CLIENTS / (name + ".conf")
            if not config.is_file() or config.is_symlink():
                run_cli("remove", name)
                raise RuntimeError("peer_config_unavailable")
            # This is the only response that contains the client private key.
            # It is never persisted by ProxUI and is marked non-cacheable.
            self.send_text(201, config.read_text(encoding="utf-8"))
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
            self.send_json(400, {"error": "invalid_request"})
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            self.send_json(503, {"error": "wireguard_operation_failed"})

    def do_DELETE(self) -> None:
        if not configured():
            self.send_json(503, {"error": "manager_not_configured"})
            return
        if not authorized(self):
            self.send_json(403, {"error": "forbidden"})
            return
        path = urlsplit(self.path).path
        match = re.fullmatch(r"/v1/peers/([a-z0-9][a-z0-9_-]{0,31})", path)
        if not match:
            self.send_json(404, {"error": "not_found"})
            return
        name = match.group(1)
        if not any(peer["name"] == name for peer in peer_list()):
            self.send_json(404, {"error": "peer_not_found"})
            return
        try:
            run_cli("remove", name)
            self.send_response(204)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            self.send_json(503, {"error": "wireguard_operation_failed"})

    def do_PUT(self) -> None:
        self.send_json(405, {"error": "method_not_allowed"})

    def do_PATCH(self) -> None:
        self.send_json(405, {"error": "method_not_allowed"})


if __name__ == "__main__":
    if not configured():
        raise SystemExit("WG API configuration is invalid")
    ThreadingHTTPServer((BIND, PORT), Handler).serve_forever()
