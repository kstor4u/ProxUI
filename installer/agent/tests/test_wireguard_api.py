from __future__ import annotations

import importlib.util
import hashlib
import hmac
import os
import re
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

SOURCE = Path(__file__).resolve().parents[2] / "ct" / "50-wireguard.sh"
SHELL = SOURCE.read_text(encoding="utf-8")
MATCH = re.search(r"wireguard_api_server_script\(\) \{\s*cat <<'PYAPI'\n(.*?)\nPYAPI\n\}", SHELL, re.DOTALL)
if MATCH is None:
    raise RuntimeError("embedded WireGuard API source not found")

os.environ["WG_API_TOKEN"] = "a" * 64
os.environ["WG_API_ALLOWED_IP"] = "10.10.10.114"
with tempfile.TemporaryDirectory() as import_dir:
    module_path = Path(import_dir) / "wireguard_api.py"
    module_path.write_text(MATCH.group(1), encoding="utf-8")
    spec = importlib.util.spec_from_file_location("wireguard_api_under_test", module_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("unable to load embedded WireGuard API")
    api = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(api)


class WireGuardApiTests(unittest.TestCase):
    def test_api_is_embedded_for_monolithic_installer(self) -> None:
        self.assertIn("wireguard_api_server_script > \"$api_tmp\"", SHELL)
        self.assertIn("pct push \"$WG_ID\" \"$api_tmp\" /usr/local/sbin/wg-proxui-api.py", SHELL)

    def test_configuration_requires_private_ipv4_and_256_bit_token(self) -> None:
        self.assertTrue(api.configured())
        api.ALLOWED_IP = "192.168.1.1"
        self.assertTrue(api.configured())
        api.ALLOWED_IP = "0.0.0.0"
        self.assertFalse(api.configured())
        api.ALLOWED_IP = "10.10.10.114"
        api.TOKEN = "short"
        self.assertFalse(api.configured())
        api.TOKEN = "a" * 64

    def signed_request(self, method: str, path: str, body: bytes = b"", peer: str = "10.10.10.114"):
        timestamp = str(int(__import__("time").time() * 1000))
        nonce = __import__("secrets").token_hex(16)
        digest = hashlib.sha256(body).hexdigest()
        canonical = "\\n".join((method, path, timestamp, nonce, digest))
        signature = hmac.new(bytes.fromhex(api.TOKEN), canonical.encode(), hashlib.sha256).hexdigest()
        return SimpleNamespace(
            command=method,
            path=path,
            headers={"X-WG-Timestamp": timestamp, "X-WG-Nonce": nonce, "X-WG-Signature": signature},
            client_address=(peer, 40000),
        )

    def test_authentication_is_source_bound_signed_and_replay_protected(self) -> None:
        request = self.signed_request("GET", "/v1/peers")
        self.assertTrue(api.authorized(request, b""))
        self.assertFalse(api.authorized(request, b""))
        wrong_peer = self.signed_request("GET", "/v1/peers", peer="10.10.10.115")
        self.assertFalse(api.authorized(wrong_peer, b""))
        wrong_signature = self.signed_request("GET", "/v1/peers")
        wrong_signature.headers["X-WG-Signature"] = "b" * 64
        self.assertFalse(api.authorized(wrong_signature, b""))

    def test_request_body_is_bounded_and_must_be_an_object(self) -> None:
        body = b'{"name":"phone","profile":"lan"}'
        request = SimpleNamespace(
            headers={"Content-Length": str(len(body))},
            rfile=BytesIO(body),
        )
        self.assertEqual(api.parse_json(api.read_body(request)), {"name": "phone", "profile": "lan"})
        request.headers["Content-Length"] = "99999"
        with self.assertRaises(ValueError):
            api.read_body(request)
        body = b'["not","an","object"]'
        request.headers["Content-Length"] = str(len(body))
        request.rfile = BytesIO(body)
        with self.assertRaises(ValueError):
            api.parse_json(api.read_body(request))

    def test_peer_inventory_exposes_only_non_secret_metadata(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            peers = Path(directory) / "peers.list"
            peers.write_text("phone lan 10.77.0.2 AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= direct\n", encoding="utf-8")
            old = api.PEERS
            api.PEERS = peers
            try:
                result = api.peer_list()
            finally:
                api.PEERS = old
        self.assertEqual(result, [{"name": "phone", "profile": "lan", "address": "10.77.0.2", "exit": "direct"}])
        self.assertNotIn("privateKey", result[0])
        self.assertNotIn("publicKey", result[0])

    def test_subprocess_never_uses_a_shell(self) -> None:
        self.assertIn("shell=False", MATCH.group(1))
        self.assertNotIn("shell=True", MATCH.group(1))


if __name__ == "__main__":
    unittest.main()
