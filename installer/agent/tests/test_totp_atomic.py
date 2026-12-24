import base64
import hashlib
import hmac
import os
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
TOTP = ROOT / "installer" / "backup-server" / "lib" / "totp.py"
SHELL_SOURCE = ROOT / "installer" / "host" / "58-actions.sh"


def hotp(key: bytes, counter: int) -> str:
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return "%06d" % (value % 1000000)


class TotpAtomicityTests(unittest.TestCase):
    def test_same_code_can_only_be_consumed_once_under_concurrency(self):
        secret = "JBSWY3DPEHPK3PXP"
        key = base64.b32decode(secret)
        now = 1_800_000_000
        step = now // 30
        code = hotp(key, step)
        with tempfile.TemporaryDirectory() as directory:
            secret_path = Path(directory) / "secret"
            state_path = Path(directory) / "state"
            secret_path.write_text(secret, encoding="ascii")
            env = dict(os.environ, TOTP_NOW=str(now))
            command = [sys.executable, str(TOTP), "verify", str(secret_path), str(state_path), code]
            first = subprocess.Popen(command, env=env)
            second = subprocess.Popen(command, env=env)
            results = sorted([first.wait(timeout=5), second.wait(timeout=5)])
            self.assertEqual(results, [0, 2])
            self.assertEqual(state_path.read_text(encoding="ascii"), str(step))

    def test_shell_action_serializes_failure_state_and_the_privileged_action(self):
        source = SHELL_SOURCE.read_text(encoding='utf-8')
        self.assertIn('exec 9>"${LOCK}.guard"', source)
        self.assertIn('flock -x 9', source)
        self.assertIn('lock_tmp="$(mktemp "${LOCK}.tmp.XXXXXX")"', source)
        self.assertIn('mv -f "$lock_tmp" "$LOCK"', source)

    def test_installer_embeds_the_same_atomic_totp_implementation(self):
        source = SHELL_SOURCE.read_text(encoding="utf-8")
        start = source.index("cat > /usr/local/lib/homelab/totp.py <<'TOTP_EOF'")
        start = source.index("\n", start) + 1
        end = source.index("\nTOTP_EOF", start)
        embedded = source[start:end].rstrip() + "\n"
        self.assertEqual(embedded, TOTP.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
