import base64
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from manifest_verifier import (
    ManifestVerificationError,
    canonical_manifest_payload,
    verify_signed_manifest,
)


@unittest.skipUnless(Path("/usr/bin/openssl").is_file(), "OpenSSL is required")
class SignedManifestVerificationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(dir="/tmp")
        cls.root = Path(cls.directory.name)
        cls.key_directory = cls.root / "keys"
        cls.key_directory.mkdir(mode=0o700)
        cls.private_key = cls.root / "proxui-signing-private.pem"
        subprocess.run(
            ["/usr/bin/openssl", "genpkey", "-algorithm", "ED25519", "-out", str(cls.private_key)],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5,
        )
        cls.public_key = cls.key_directory / "proxui-test-2026.pub.pem"
        subprocess.run(
            ["/usr/bin/openssl", "pkey", "-in", str(cls.private_key), "-pubout", "-out", str(cls.public_key)],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5,
        )
        os.chmod(cls.key_directory, 0o700)
        os.chmod(cls.public_key, 0o644)

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def setUp(self):
        now = datetime.now(timezone.utc)
        self.now = now
        self.manifest = {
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
            "issuedAt": now.isoformat(),
            "expiresAt": (now + timedelta(minutes=5)).isoformat(),
            "nonce": str(uuid.uuid4()),
            "keyId": "proxui-test-2026",
            "signature": "",
        }
        self.sign()

    def sign(self):
        payload_path = self.root / "manifest-payload.json"
        signature_path = self.root / "manifest-signature.bin"
        payload_path.write_bytes(canonical_manifest_payload(self.manifest))
        subprocess.run(
            [
                "/usr/bin/openssl", "pkeyutl", "-sign", "-inkey",
                str(self.private_key), "-rawin", "-in", str(payload_path),
                "-out", str(signature_path),
            ],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5,
        )
        self.manifest["signature"] = base64.b64encode(signature_path.read_bytes()).decode("ascii")

    def verify(self, manifest=None, **kwargs):
        return verify_signed_manifest(
            self.manifest if manifest is None else manifest,
            key_directory=self.key_directory,
            expected_audience="proxmox-lab-agent",
            required_uid=os.getuid(),
            now=self.now,
            **kwargs,
        )

    def test_valid_signature_is_accepted(self):
        result = self.verify()
        self.assertEqual(result["operationId"], self.manifest["operationId"])

    def test_modified_operation_is_rejected(self):
        changed = dict(self.manifest, operation="remove")
        with self.assertRaisesRegex(ManifestVerificationError, "signature_invalid"):
            self.verify(changed)

    def test_modified_target_is_rejected(self):
        changed = dict(self.manifest, target=dict(self.manifest["target"], guestId=102))
        with self.assertRaisesRegex(ManifestVerificationError, "signature_invalid"):
            self.verify(changed)

    def test_wrong_audience_is_rejected_before_signature(self):
        with self.assertRaisesRegex(ManifestVerificationError, "manifest_audience_mismatch"):
            self.verify(dict(self.manifest, audience="another-agent"))

    def test_wrong_issuer_is_rejected(self):
        with self.assertRaisesRegex(ManifestVerificationError, "manifest_issuer_mismatch"):
            self.verify(dict(self.manifest, issuer="other"))

    def test_expired_manifest_is_rejected(self):
        changed = dict(self.manifest, expiresAt=(self.now - timedelta(seconds=1)).isoformat())
        with self.assertRaisesRegex(ManifestVerificationError, "manifest_expired"):
            self.verify(changed)

    def test_future_issued_at_is_rejected(self):
        changed = dict(self.manifest, issuedAt=(self.now + timedelta(minutes=2)).isoformat())
        with self.assertRaisesRegex(ManifestVerificationError, "manifest_issued_in_future"):
            self.verify(changed)

    def test_lifetime_over_ten_minutes_is_rejected(self):
        changed = dict(
            self.manifest,
            expiresAt=(self.now + timedelta(minutes=11)).isoformat(),
        )
        with self.assertRaisesRegex(ManifestVerificationError, "manifest_lifetime_invalid"):
            self.verify(changed)

    def test_malformed_signature_encoding_is_rejected(self):
        changed = dict(self.manifest, signature="not-base64")
        with self.assertRaisesRegex(ManifestVerificationError, "signature_encoding_invalid"):
            self.verify(changed)

    def test_unknown_fields_are_rejected(self):
        changed = dict(self.manifest, shell="uptime")
        with self.assertRaisesRegex(ManifestVerificationError, "manifest_shape_invalid"):
            self.verify(changed)

    def test_key_id_path_traversal_is_rejected(self):
        changed = dict(self.manifest, keyId="../outside")
        with self.assertRaisesRegex(ManifestVerificationError, "key_id_invalid"):
            self.verify(changed)

    def test_missing_signing_key_is_rejected(self):
        changed = dict(self.manifest, keyId="missing-key")
        with self.assertRaisesRegex(ManifestVerificationError, "signing_key_unavailable"):
            self.verify(changed)

    def test_key_directory_permissions_fail_closed(self):
        os.chmod(self.key_directory, 0o777)
        try:
            with self.assertRaisesRegex(ManifestVerificationError, "key_directory_permissions_invalid"):
                self.verify()
        finally:
            os.chmod(self.key_directory, 0o700)


    def test_key_directory_rejects_writable_grandparent(self):
        unsafe = self.root / "unsafe-ancestor"
        nested = unsafe / "nested"
        key_directory = nested / "keys"
        key_directory.mkdir(parents=True, mode=0o700)
        os.chmod(unsafe, 0o777)
        os.chmod(nested, 0o700)
        shutil.copy2(self.public_key, key_directory / self.public_key.name)
        os.chmod(key_directory, 0o700)
        with self.assertRaisesRegex(ManifestVerificationError, "key_directory_permissions_invalid"):
            verify_signed_manifest(
                self.manifest,
                key_directory=key_directory,
                expected_audience="proxmox-lab-agent",
                required_uid=os.getuid(),
                now=self.now,
            )
        os.chmod(unsafe, 0o700)

    def test_key_directory_rejects_symlinked_ancestor(self):
        alias = self.root / "key-parent-alias"
        alias.symlink_to(self.root, target_is_directory=True)
        path_through_alias = alias / "keys"
        with self.assertRaisesRegex(ManifestVerificationError, "key_directory_permissions_invalid"):
            verify_signed_manifest(
                self.manifest,
                key_directory=path_through_alias,
                expected_audience="proxmox-lab-agent",
                required_uid=os.getuid(),
                now=self.now,
            )

    def test_wrong_key_algorithm_is_rejected(self):
        rsa_private = self.root / "rsa-private.pem"
        rsa_public = self.key_directory / "rsa-key.pub.pem"
        subprocess.run(
            ["/usr/bin/openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(rsa_private)],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10,
        )
        subprocess.run(
            ["/usr/bin/openssl", "pkey", "-in", str(rsa_private), "-pubout", "-out", str(rsa_public)],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5,
        )
        os.chmod(rsa_public, 0o644)
        changed = dict(self.manifest, keyId="rsa-key")
        with self.assertRaisesRegex(ManifestVerificationError, "signing_key_algorithm_invalid"):
            self.verify(changed)


if __name__ == "__main__":
    unittest.main()
