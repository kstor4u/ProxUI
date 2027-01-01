import json
import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from preflight_config import PreflightConfigError, load_preflight_target


class PreflightConfigTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(dir="/tmp")
        self.path = Path(self.directory.name) / "preflight-target.json"
        self.target = {
            "serverId": "c" * 24,
            "guestType": "ct",
            "guestId": 101,
            "instanceId": "swag-main",
        }

    def tearDown(self):
        self.directory.cleanup()

    def write(self, raw=None, mode=0o600):
        self.path.write_text(
            raw if raw is not None else json.dumps(self.target),
            encoding="utf-8",
        )
        self.path.chmod(mode)

    def test_loads_exact_root_owned_target_with_private_permissions(self):
        self.write()
        result = load_preflight_target(str(self.path), required_uid=os.geteuid())
        self.assertEqual(result, self.target)
        self.assertIsNot(result, self.target)

    def test_rejects_relative_config_path(self):
        with self.assertRaisesRegex(PreflightConfigError, "config_invalid"):
            load_preflight_target("relative-target.json", required_uid=os.geteuid())

    def test_rejects_parent_traversal_in_absolute_path(self):
        path = str(Path(self.directory.name) / ".." / "outside" / "target.json")
        with self.assertRaisesRegex(PreflightConfigError, "config_invalid"):
            load_preflight_target(path, required_uid=os.geteuid())

    def test_rejects_group_or_world_writable_parent_directory(self):
        self.write()
        parent = Path(self.directory.name)
        parent.chmod(0o777)
        try:
            with self.assertRaisesRegex(PreflightConfigError, "parent_permissions_invalid"):
                load_preflight_target(str(self.path), required_uid=os.geteuid())
        finally:
            parent.chmod(0o700)

    def test_rejects_group_or_world_access(self):
        self.write(mode=0o640)
        with self.assertRaisesRegex(PreflightConfigError, "permissions_invalid"):
            load_preflight_target(str(self.path), required_uid=os.geteuid())

    def test_rejects_wrong_owner(self):
        self.write()
        real_fstat = os.fstat

        def wrong_file_owner(descriptor):
            metadata = real_fstat(descriptor)
            if stat.S_ISREG(metadata.st_mode):
                return SimpleNamespace(st_mode=metadata.st_mode, st_uid=os.geteuid() + 1)
            return metadata

        with patch("preflight_config.os.fstat", side_effect=wrong_file_owner):
            with self.assertRaisesRegex(PreflightConfigError, "owner_invalid"):
                load_preflight_target(str(self.path), required_uid=os.geteuid())

    def test_rejects_symbolic_link(self):
        self.write()
        link = self.path.with_name("target-link.json")
        link.symlink_to(self.path)
        with self.assertRaisesRegex(PreflightConfigError, "unavailable"):
            load_preflight_target(str(link), required_uid=os.geteuid())

    def test_rejects_symlinked_parent_directory(self):
        real_parent = Path(self.directory.name) / "real-parent"
        real_parent.mkdir()
        target_path = real_parent / "preflight-target.json"
        target_path.write_text(json.dumps(self.target), encoding="utf-8")
        target_path.chmod(0o600)
        linked_parent = Path(self.directory.name) / "linked-parent"
        linked_parent.symlink_to(real_parent, target_is_directory=True)
        with self.assertRaisesRegex(PreflightConfigError, "unavailable"):
            load_preflight_target(str(linked_parent / "preflight-target.json"), required_uid=os.geteuid())

    def test_rejects_non_regular_file(self):
        with self.assertRaisesRegex(PreflightConfigError, "not_regular"):
            load_preflight_target(str(self.directory.name), required_uid=os.geteuid())

    def test_rejects_duplicate_json_keys(self):
        self.write('{"serverId":"' + "c" * 24 + '","serverId":"' + "d" * 24 + '","guestType":"ct","guestId":101,"instanceId":"swag-main"}')
        with self.assertRaisesRegex(PreflightConfigError, "duplicate_key"):
            load_preflight_target(str(self.path), required_uid=os.geteuid())

    def test_rejects_extra_or_missing_fields(self):
        self.write(json.dumps({**self.target, "command": "uptime"}))
        with self.assertRaisesRegex(PreflightConfigError, "shape_invalid"):
            load_preflight_target(str(self.path), required_uid=os.geteuid())

    def test_rejects_invalid_guest_and_instance_identity(self):
        for key, value in (("guestType", "vm"), ("guestId", True), ("instanceId", "../swag")):
            with self.subTest(key=key):
                self.write(json.dumps({**self.target, key: value}))
                with self.assertRaisesRegex(PreflightConfigError, "target_invalid"):
                    load_preflight_target(str(self.path), required_uid=os.geteuid())

    def test_rejects_oversized_file(self):
        self.write(" " * 2049)
        with self.assertRaisesRegex(PreflightConfigError, "size_invalid"):
            load_preflight_target(str(self.path), required_uid=os.geteuid())


if __name__ == "__main__":
    unittest.main()
