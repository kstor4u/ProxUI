###############################################################################
#                   PROXUI — GESTION DES CLÉS SSH PAR APPAREIL                #
###############################################################################

# API privée du seul compte ADMIN_USER sur l'hôte Proxmox.
# Les clés privées restent sur les appareils ; ProxUI ne reçoit que les clés .pub.
# Le service est lié au bridge privé, filtré par IP et authentifié par HMAC + TLS.

proxui_ssh_api_script() {
    cat <<'PYSSH'
#!/usr/bin/env python3
from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import os
import pwd
import re
import ssl
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

BIND = os.environ.get("SSH_API_BIND", "")
PORT = int(os.environ.get("SSH_API_PORT", "8766"))
TOKEN = os.environ.get("SSH_API_TOKEN", "")
ALLOWED_IP = os.environ.get("SSH_API_ALLOWED_IP", "")
TARGET_USER = os.environ.get("SSH_API_USER", "")
TARGET_HOME = os.environ.get("SSH_API_HOME", "")
INVENTORY = Path("/etc/proxui/ssh-devices.json")
CERT = Path("/etc/proxui/ssh-api.crt")
KEY = Path("/etc/proxui/ssh-api.key")
MAX_BODY = 8192
DEVICE_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
ALLOWED_KEY_TYPES = {
    "ssh-ed25519", "ssh-rsa", "ecdsa-sha2-nistp256",
    "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521",
    "sk-ssh-ed25519@openssh.com", "sk-ecdsa-sha2-nistp256@openssh.com",
}
NONCES: dict[str, float] = {}
NONCE_LOCK = threading.Lock()


def configured() -> bool:
    try:
        bind = ipaddress.ip_address(BIND)
        peer = ipaddress.ip_address(ALLOWED_IP)
        account = pwd.getpwnam(TARGET_USER)
    except (ValueError, KeyError):
        return False
    private = any(bind in ipaddress.ip_network(network) and peer in ipaddress.ip_network(network)
                  for network in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
    return (
        bind.version == 4 and peer.version == 4 and private
        and bool(re.fullmatch(r"[a-f0-9]{64}", TOKEN))
        and bool(re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", TARGET_USER))
        and account.pw_dir == TARGET_HOME
        and Path(TARGET_HOME).is_absolute()
    )


def read_body(handler: BaseHTTPRequestHandler) -> bytes:
    length = handler.headers.get("Content-Length", "0")
    if length == "0":
        return b""
    if not re.fullmatch(r"[1-9][0-9]{0,3}", length) or int(length) > MAX_BODY:
        raise ValueError("invalid_body_size")
    raw = handler.rfile.read(int(length))
    if len(raw) != int(length):
        raise ValueError("invalid_body_size")
    return raw


def authorized(handler: BaseHTTPRequestHandler, raw_body: bytes) -> bool:
    try:
        if str(ipaddress.ip_address(handler.client_address[0])) != ALLOWED_IP:
            return False
        timestamp = handler.headers.get("X-SSH-Timestamp", "")
        nonce = handler.headers.get("X-SSH-Nonce", "")
        signature = handler.headers.get("X-SSH-Signature", "")
        if not re.fullmatch(r"[0-9]{13}", timestamp) or abs(time.time() * 1000 - int(timestamp)) > 30_000:
            return False
        if not re.fullmatch(r"[a-f0-9]{32}", nonce) or not re.fullmatch(r"[a-f0-9]{64}", signature):
            return False
        canonical = "\n".join((handler.command, urlsplit(handler.path).path, timestamp, nonce, hashlib.sha256(raw_body).hexdigest()))
        expected = hmac.new(bytes.fromhex(TOKEN), canonical.encode("utf-8"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            return False
        now = time.time()
        with NONCE_LOCK:
            for old_nonce, expires in list(NONCES.items()):
                if expires < now:
                    NONCES.pop(old_nonce, None)
            if nonce in NONCES:
                return False
            NONCES[nonce] = now + 60
        return True
    except (ValueError, TypeError):
        return False


def load_inventory() -> list[dict[str, str]]:
    if not INVENTORY.exists():
        return []
    if INVENTORY.is_symlink() or not INVENTORY.is_file():
        raise RuntimeError("inventory_unsafe")
    raw = json.loads(INVENTORY.read_text(encoding="utf-8"))
    if not isinstance(raw, list) or len(raw) > 256:
        raise RuntimeError("inventory_invalid")
    return raw


def atomic_write(path: Path, content: bytes, mode: int, uid: int, gid: int) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.parent.is_symlink() or path.is_symlink():
        raise RuntimeError("unsafe_path")
    descriptor, temporary = tempfile.mkstemp(prefix=".proxui-", dir=str(path.parent))
    try:
        os.fchmod(descriptor, mode)
        os.fchown(descriptor, uid, gid)
        with os.fdopen(descriptor, "wb", closefd=True) as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass


def target_paths():
    account = pwd.getpwnam(TARGET_USER)
    home = Path(account.pw_dir)
    ssh_dir = home / ".ssh"
    if home != Path(TARGET_HOME) or ssh_dir.is_symlink():
        raise RuntimeError("target_path_invalid")
    ssh_dir.mkdir(mode=0o700, exist_ok=True)
    os.chown(ssh_dir, account.pw_uid, account.pw_gid)
    os.chmod(ssh_dir, 0o700)
    authorized_keys = ssh_dir / "authorized_keys"
    if authorized_keys.is_symlink():
        raise RuntimeError("authorized_keys_unsafe")
    if not authorized_keys.exists():
        atomic_write(authorized_keys, b"", 0o600, account.pw_uid, account.pw_gid)
    return account, authorized_keys


def parse_public_key(value: object) -> tuple[str, str, str]:
    if not isinstance(value, str) or len(value) > 4096 or "\n" in value or "\r" in value:
        raise ValueError("invalid_public_key")
    parts = value.strip().split()
    if len(parts) not in (2, 3) or parts[0] not in ALLOWED_KEY_TYPES:
        raise ValueError("invalid_public_key")
    try:
        decoded = base64.b64decode(parts[1], validate=True)
    except ValueError as exc:
        raise ValueError("invalid_public_key") from exc
    if not decoded or len(decoded) > 2048:
        raise ValueError("invalid_public_key")
    normalized = parts[0] + " " + parts[1]
    result = subprocess.run(
        ["/usr/bin/ssh-keygen", "-lf", "-"], input=(normalized + "\n").encode(),
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, shell=False, timeout=3, check=False,
        env={"PATH": "/usr/bin:/bin", "LANG": "C"},
    )
    if result.returncode != 0:
        raise ValueError("invalid_public_key")
    fields = result.stdout.decode("utf-8", errors="strict").split()
    if len(fields) < 2 or not re.fullmatch(r"SHA256:[A-Za-z0-9+/]+", fields[1]):
        raise ValueError("invalid_public_key")
    if parts[0] == "ssh-rsa" and (not fields[0].isdigit() or int(fields[0]) < 2048):
        raise ValueError("rsa_key_too_small")
    return normalized, fields[1], parts[0]


def send_json(handler: BaseHTTPRequestHandler, status: int, value: object) -> None:
    raw = json.dumps(value, separators=(",", ":"), ensure_ascii=True).encode()
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(raw)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(raw)


class Handler(BaseHTTPRequestHandler):
    server_version = "ProxUI-SSH/1"
    sys_version = ""

    def log_message(self, _format: str, *args: object) -> None:
        return

    def do_GET(self) -> None:
        if not configured():
            send_json(self, 503, {"error": "manager_not_configured"})
            return
        try:
            body = read_body(self)
        except ValueError:
            send_json(self, 400, {"error": "invalid_body"})
            return
        if body or not authorized(self, body):
            send_json(self, 403, {"error": "forbidden"})
            return
        if urlsplit(self.path).path != "/v1/devices":
            send_json(self, 404, {"error": "not_found"})
            return
        try:
            records = load_inventory()
            send_json(self, 200, {"devices": [
                {"id": item["id"], "label": item["label"], "fingerprint": item["fingerprint"], "createdAt": item["createdAt"]}
                for item in records
            ]})
        except (OSError, ValueError, RuntimeError, KeyError, TypeError):
            send_json(self, 503, {"error": "inventory_unavailable"})

    def do_POST(self) -> None:
        if not configured():
            send_json(self, 503, {"error": "manager_not_configured"})
            return
        try:
            raw = read_body(self)
        except ValueError:
            send_json(self, 400, {"error": "invalid_body"})
            return
        if not authorized(self, raw):
            send_json(self, 403, {"error": "forbidden"})
            return
        if urlsplit(self.path).path != "/v1/devices":
            send_json(self, 404, {"error": "not_found"})
            return
        try:
            value = json.loads(raw.decode("utf-8", errors="strict"))
            if not isinstance(value, dict) or set(value) != {"id", "label", "publicKey"}:
                raise ValueError("invalid_request")
            device_id, label = value["id"], value["label"]
            if not isinstance(device_id, str) or not DEVICE_ID.fullmatch(device_id):
                raise ValueError("invalid_device_id")
            if not isinstance(label, str) or not 1 <= len(label) <= 64 or any(ord(char) < 32 for char in label):
                raise ValueError("invalid_label")
            key, fingerprint, _key_type = parse_public_key(value["publicKey"])
            records = load_inventory()
            if any(item.get("id") == device_id or item.get("fingerprint") == fingerprint for item in records):
                send_json(self, 409, {"error": "device_exists"})
                return
            account, authorized_keys = target_paths()
            old_keys = authorized_keys.read_bytes()
            marker = "proxui-device:" + device_id
            new_line = (key + " " + marker + "\n").encode()
            updated_keys = old_keys.rstrip(b"\n") + (b"\n" if old_keys else b"") + new_line
            record = {
                "id": device_id, "label": label, "fingerprint": fingerprint,
                "createdAt": datetime.now(timezone.utc).isoformat(),
            }
            atomic_write(authorized_keys, updated_keys, 0o600, account.pw_uid, account.pw_gid)
            try:
                atomic_write(INVENTORY, json.dumps(records + [record], separators=(",", ":")).encode(), 0o600, 0, 0)
            except Exception:
                atomic_write(authorized_keys, old_keys, 0o600, account.pw_uid, account.pw_gid)
                raise
            send_json(self, 201, record)
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
            send_json(self, 400, {"error": "invalid_request"})
        except (OSError, RuntimeError, KeyError, TypeError, subprocess.TimeoutExpired):
            send_json(self, 503, {"error": "ssh_key_operation_failed"})

    def do_DELETE(self) -> None:
        if not configured():
            send_json(self, 503, {"error": "manager_not_configured"})
            return
        try:
            body = read_body(self)
        except ValueError:
            send_json(self, 400, {"error": "invalid_body"})
            return
        if body or not authorized(self, body):
            send_json(self, 403, {"error": "forbidden"})
            return
        match = re.fullmatch(r"/v1/devices/([a-z0-9][a-z0-9_-]{0,31})", urlsplit(self.path).path)
        if not match:
            send_json(self, 404, {"error": "not_found"})
            return
        device_id = match.group(1)
        try:
            records = load_inventory()
            target = next((item for item in records if item.get("id") == device_id), None)
            if target is None:
                send_json(self, 404, {"error": "device_not_found"})
                return
            account, authorized_keys = target_paths()
            old_keys = authorized_keys.read_bytes()
            marker = ("proxui-device:" + device_id).encode()
            updated_keys = b"".join(line for line in old_keys.splitlines(keepends=True) if marker not in line)
            atomic_write(authorized_keys, updated_keys, 0o600, account.pw_uid, account.pw_gid)
            try:
                remaining = [item for item in records if item.get("id") != device_id]
                atomic_write(INVENTORY, json.dumps(remaining, separators=(",", ":")).encode(), 0o600, 0, 0)
            except Exception:
                atomic_write(authorized_keys, old_keys, 0o600, account.pw_uid, account.pw_gid)
                raise
            self.send_response(204)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
        except (OSError, RuntimeError, KeyError, TypeError):
            send_json(self, 503, {"error": "ssh_key_operation_failed"})

    def do_PUT(self) -> None:
        send_json(self, 405, {"error": "method_not_allowed"})

    def do_PATCH(self) -> None:
        send_json(self, 405, {"error": "method_not_allowed"})


if __name__ == "__main__":
    if not configured():
        raise SystemExit("SSH API configuration is invalid")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(certfile=str(CERT), keyfile=str(KEY))
    server = ThreadingHTTPServer((BIND, PORT), Handler)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    server.serve_forever()
PYSSH
}

deploy_proxui_ssh_api() {
    local token env_tmp cert_tmp unit_tmp home bind_ip allowed_ip
    [[ -n "${ADMIN_USER:-}" && "$ADMIN_USER" != "root" ]] || die "La gestion SSH ProxUI nécessite un ADMIN_USER non-root."
    id "$ADMIN_USER" >/dev/null 2>&1 || die "Le compte ADMIN_USER doit exister avant la gestion SSH ProxUI."
    [[ "${PRIVATE_GW:-}" =~ ^[0-9.]+$ && "${PROXUI_IP:-}" =~ ^[0-9.]+(/[0-9]{1,2})?$ ]] || die "Adresses privées ProxUI/Proxmox invalides pour l'API SSH."
    home="$(getent passwd "$ADMIN_USER" | cut -d: -f6)"
    [[ "$home" =~ ^/[A-Za-z0-9/._-]+$ && "$home" != *"/../"* && -d "$home" && ! -L "$home" ]] || die "Répertoire personnel de ADMIN_USER invalide."
    [[ ! -L "$home/.ssh" ]] || die "Le répertoire .ssh de ADMIN_USER ne doit pas être un lien symbolique."
    install -d -m 0700 "$home/.ssh"
    chown "$ADMIN_USER:$(id -gn "$ADMIN_USER")" "$home/.ssh"
    bind_ip="$PRIVATE_GW"
    allowed_ip="${PROXUI_IP%%/*}"
    install -d -m 0700 /etc/proxui
    token="$(sed -n 's/^SSH_API_TOKEN=//p' /etc/proxui/ssh-api.env 2>/dev/null | tr -d '\r\n')"
    if [[ ! "$token" =~ ^[a-f0-9]{64}$ ]]; then token="$(openssl rand -hex 32)"; fi
    env_tmp="$(mktemp)"
    cat > "$env_tmp" <<EOF_SSHENV
SSH_API_BIND=$bind_ip
SSH_API_PORT=8766
SSH_API_TOKEN=$token
SSH_API_ALLOWED_IP=$allowed_ip
SSH_API_USER=$ADMIN_USER
SSH_API_HOME=$home
EOF_SSHENV
    install -m 0600 "$env_tmp" /etc/proxui/ssh-api.env
    rm -f "$env_tmp"

    cert_tmp="$(mktemp)"
    cat > "$cert_tmp" <<EOF_SSHCERT
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ ! -s /etc/proxui/ssh-api.crt || ! -s /etc/proxui/ssh-api.key ]] || ! openssl x509 -in /etc/proxui/ssh-api.crt -noout -ext subjectAltName 2>/dev/null | grep -Fq "IP Address:$bind_ip"; then
    openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 3650 \
        -keyout /etc/proxui/ssh-api.key -out /etc/proxui/ssh-api.crt \
        -subj "/CN=proxui-ssh-manager" \
        -addext "subjectAltName=IP:$bind_ip" \
        -addext "basicConstraints=critical,CA:TRUE" \
        -addext "keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign" \
        -addext "extendedKeyUsage=serverAuth"
fi
chmod 0600 /etc/proxui/ssh-api.key
chmod 0644 /etc/proxui/ssh-api.crt
EOF_SSHCERT
    bash "$cert_tmp"
    rm -f "$cert_tmp"

    cert_tmp="$(mktemp)"
    proxui_ssh_api_script > "$cert_tmp"
    install -m 0700 "$cert_tmp" /usr/local/sbin/proxui-ssh-api.py
    rm -f "$cert_tmp"

    unit_tmp="$(mktemp)"
    cat > "$unit_tmp" <<EOF_SSHUNIT
[Unit]
Description=ProxUI restricted SSH public-key management API
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
Group=root
EnvironmentFile=/etc/proxui/ssh-api.env
ExecStartPre=/bin/sh -c '/usr/sbin/iptables -C INPUT -i $PRIVATE_BRIDGE -p tcp -s "$allowed_ip" --dport 8766 -j ACCEPT || /usr/sbin/iptables -I INPUT 1 -i $PRIVATE_BRIDGE -p tcp -s "$allowed_ip" --dport 8766 -j ACCEPT'
ExecStartPre=/bin/sh -c '/usr/sbin/iptables -C INPUT -i $PRIVATE_BRIDGE -p tcp --dport 8766 -j DROP || /usr/sbin/iptables -I INPUT 2 -i $PRIVATE_BRIDGE -p tcp --dport 8766 -j DROP'
ExecStart=/usr/bin/python3 /usr/local/sbin/proxui-ssh-api.py
ExecStopPost=/bin/sh -c '/usr/sbin/iptables -D INPUT -i $PRIVATE_BRIDGE -p tcp -s "$allowed_ip" --dport 8766 -j ACCEPT 2>/dev/null || true; /usr/sbin/iptables -D INPUT -i $PRIVATE_BRIDGE -p tcp --dport 8766 -j DROP 2>/dev/null || true'
Restart=on-failure
RestartSec=3
TimeoutStartSec=10
TimeoutStopSec=5
UMask=0077
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=read-only
PrivateTmp=true
ReadWritePaths=/etc/proxui $home/.ssh
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
MemoryMax=128M
TasksMax=16

[Install]
WantedBy=multi-user.target
EOF_SSHUNIT
    install -m 0644 "$unit_tmp" /etc/systemd/system/proxui-ssh-api.service
    rm -f "$unit_tmp"
    systemctl daemon-reload
    systemctl enable proxui-ssh-api.service
    systemctl restart proxui-ssh-api.service
}
