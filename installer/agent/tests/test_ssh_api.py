from __future__ import annotations

import hashlib
import hmac
import getpass
import importlib.util
import os
import re
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[2] / "host" / "17-proxui-ssh-api.sh"
SHELL = SOURCE.read_text(encoding="utf-8")
MATCH = re.search(r"proxui_ssh_api_script\(\) \{\s*cat <<'PYSSH'\n(.*?)\nPYSSH\n\}", SHELL, re.DOTALL)
if MATCH is None:
    raise RuntimeError("embedded ProxUI SSH API source not found")

ACCOUNT = __import__("pwd").getpwnam(getpass.getuser())
os.environ["SSH_API_BIND"] = "10.10.10.1"
os.environ["SSH_API_PORT"] = "8766"
os.environ["SSH_API_TOKEN"] = "a" * 64
os.environ["SSH_API_ALLOWED_IP"] = "10.10.10.114"
os.environ["SSH_API_USER"] = ACCOUNT.pw_name
os.environ["SSH_API_HOME"] = ACCOUNT.pw_dir
with tempfile.TemporaryDirectory() as import_dir:
    module_path = Path(import_dir) / "proxui_ssh_api.py"
    module_path.write_text(MATCH.group(1), encoding="utf-8")
    spec = importlib.util.spec_from_file_location("proxui_ssh_api_under_test", module_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("unable to load embedded ProxUI SSH API")
    api = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(api)


class SshApiTests(unittest.TestCase):
    def signed_request(self, method: str, path: str, peer: str = "10.10.10.114"):
        timestamp = str(int(time.time() * 1000))
        nonce = __import__("secrets").token_hex(16)
        digest = hashlib.sha256(b"").hexdigest()
        canonical = "\n".join((method, path, timestamp, nonce, digest))
        signature = hmac.new(bytes.fromhex(api.TOKEN), canonical.encode(), hashlib.sha256).hexdigest()
        return SimpleNamespace(
            command=method,
            path=path,
            headers={"X-SSH-Timestamp": timestamp, "X-SSH-Nonce": nonce, "X-SSH-Signature": signature},
            client_address=(peer, 40000),
        )

    def test_api_is_embedded_in_monolithic_installer(self) -> None:
        self.assertIn("proxui_ssh_api_script > \"$cert_tmp\"", SHELL)
        self.assertIn("systemctl enable proxui-ssh-api.service", SHELL)
        self.assertIn("systemctl restart proxui-ssh-api.service", SHELL)

    def test_configuration_is_private_and_fixed_to_admin_account(self) -> None:
        self.assertTrue(api.configured())
        api.ALLOWED_IP = "8.8.8.8"
        self.assertFalse(api.configured())
        api.ALLOWED_IP = "10.10.10.114"
        api.TOKEN = "short"
        self.assertFalse(api.configured())
        api.TOKEN = "a" * 64

    def test_hmac_is_source_bound_and_replay_protected(self) -> None:
        request = self.signed_request("GET", "/v1/devices")
        self.assertTrue(api.authorized(request, b""))
        self.assertFalse(api.authorized(request, b""))
        other = self.signed_request("GET", "/v1/devices", peer="10.10.10.115")
        self.assertFalse(api.authorized(other, b""))

    @unittest.skipUnless(shutil.which("ssh-keygen"), "ssh-keygen is required")
    def test_only_plain_openssh_public_keys_are_accepted(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            key_path = Path(directory) / "device"
            subprocess.run(
                ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(key_path)],
                check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            public_key = key_path.with_suffix(".pub").read_text(encoding="utf-8").strip()
        normalized, fingerprint, key_type = api.parse_public_key(public_key)
        self.assertTrue(normalized.startswith("ssh-ed25519 "))
        self.assertEqual(key_type, "ssh-ed25519")
        self.assertTrue(fingerprint.startswith("SHA256:"))
        with self.assertRaises(ValueError):
            api.parse_public_key('command="id" ssh-ed25519 AAAA')

    def test_inventory_path_is_replaced_atomically_with_private_mode(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "devices.json"
            api.atomic_write(target, b"[]", 0o600, os.getuid(), os.getgid())
            self.assertEqual(target.read_bytes(), b"[]")
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
