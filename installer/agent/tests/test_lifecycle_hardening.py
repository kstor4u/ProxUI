"""Fault-injection, quota, terminal-transition and dry-run configuration checks."""
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
import uuid
from pathlib import Path
from unittest import mock

AGENT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(AGENT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import job_store
import server
from job_store import JobStore, JobStoreError
from operation_store import TERMINAL_STATES, OperationStore, OperationStoreError, manifest_digest
from test_operation_store import _manifest, _receipt


def _request():
    return {"requestId": str(uuid.uuid4()), "serviceId": "swag", "operation": "status"}


class JobQueueHardeningTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = JobStore(Path(self.temp.name) / "jobs.sqlite3")

    def tearDown(self):
        self.temp.cleanup()

    def test_queue_quota_fails_closed(self):
        with mock.patch.object(job_store, "MAX_QUEUED_JOBS", 2):
            for _ in range(2):
                self.store.enqueue(_request(), "a" * 64, b"{}")
            with self.assertRaisesRegex(JobStoreError, "queue_full"):
                self.store.enqueue(_request(), "a" * 64, b"{}")

    def test_concurrent_identical_requests_create_one_job(self):
        request, results = _request(), []
        threads = [threading.Thread(target=lambda: results.append(self.store.enqueue(request, "a" * 64, b"{}"))) for _ in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(len({job["jobId"] for job, _ in results}), 1)
        self.assertEqual(sum(created for _, created in results), 1)

    def test_a_job_is_claimed_once(self):
        self.store.enqueue(_request(), "a" * 64, b"{}")
        self.assertIsNotNone(self.store.claim_next())
        self.assertIsNone(self.store.claim_next())

    def test_locked_database_during_completion_is_retried(self):
        calls = []

        class Flaky:
            def complete(self, job_id, **outcome):
                calls.append(job_id)
                if len(calls) == 1:
                    raise sqlite3.OperationalError("database is locked")

        worker = server.JobWorker(Flaky(), lambda payload: {})
        with mock.patch.object(worker.stopping, "wait", return_value=False):
            worker._complete_with_retry("job-1", error="status_probe_failed")
        self.assertEqual(len(calls), 2)

    def test_connections_beyond_the_limit_are_dropped(self):
        httpd = server.AgentHTTPServer(("127.0.0.1", 0), server.AgentHandler)
        try:
            for _ in range(httpd.max_connections):
                self.assertTrue(httpd._connection_slots.acquire(blocking=False))
            left, right = socket.socketpair()
            httpd.process_request(left, ("127.0.0.1", 0))
            right.settimeout(2)
            self.assertEqual(right.recv(1), b"")
            right.close()
        finally:
            httpd.server_close()


class TerminalTransitionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = OperationStore(Path(self.temp.name) / "operations.sqlite3")

    def tearDown(self):
        self.temp.cleanup()

    def _running(self):
        manifest = _manifest()
        self.store.accept(manifest, manifest_digest(manifest))
        self.store.queue(manifest["operationId"])
        self.store.claim_specific(manifest["operationId"])
        return manifest

    def test_terminal_operations_never_move_again(self):
        outcomes = {
            "succeeded": {"receipt": _receipt("verified", "done")},
            "failed": {"receipt": _receipt(), "error_code": "operation_failed"},
            "cancelled": {"receipt": _receipt()},
            "preflight_passed": {"receipt": _receipt()},
        }
        self.assertEqual(set(outcomes) | {"expired"}, set(TERMINAL_STATES))
        for outcome, arguments in outcomes.items():
            with self.subTest(outcome=outcome):
                manifest = self._running()
                operation_id = manifest["operationId"]
                self.store.finish(operation_id, outcome, **arguments)
                for attempt in (
                    lambda: self.store.queue(operation_id),
                    lambda: self.store.finish(operation_id, "succeeded", receipt=_receipt("verified", "again")),
                ):
                    with self.assertRaises(OperationStoreError):
                        attempt()
                # An exact replay returns the stored result instead of running again.
                replay, created = self.store.accept(manifest, manifest_digest(manifest))
                self.assertFalse(created)
                self.assertEqual(replay["status"], outcome)


class CheckConfigTests(unittest.TestCase):
    def _run(self, directory, *arguments):
        environment = {
            "PATH": os.environ.get("PATH", ""),
            "HIS_ALLOWED_CLIENT_CN": "proxui-test",
            "HIS_AGENT_DB": str(Path(directory) / "state" / "jobs.sqlite3"),
            "HIS_AGENT_CERT": str(Path(directory) / "server.crt"),
            "HIS_AGENT_KEY": str(Path(directory) / "server.key"),
            "HIS_AGENT_CLIENT_CA": str(Path(directory) / "ca.crt"),
        }
        return subprocess.run(
            [sys.executable, str(AGENT / "server.py"), *arguments],
            env=environment, capture_output=True, text=True, timeout=30,
        )

    def test_invalid_configuration_fails_without_creating_anything(self):
        with tempfile.TemporaryDirectory() as directory:
            result = self._run(directory, "--check-config")
            self.assertEqual(result.returncode, 1)
            self.assertIn("startup_failed", result.stderr)
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_unknown_argument_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertIn("arguments_invalid", self._run(directory, "--bogus").stderr)

    def test_dry_run_never_opens_a_socket_or_creates_state(self):
        with mock.patch.object(server, "load_config") as load, mock.patch.object(server, "AgentHTTPServer") as listener:
            self.assertEqual(server.check_config(), 0)
        load.assert_called_once_with(create=False)
        listener.assert_not_called()

    def test_installer_never_enables_starts_or_opens_anything(self):
        script = (AGENT / "install.sh").read_text(encoding="utf-8")
        outside_heredocs, skipping = [], False
        for line in script.splitlines():
            if "<<'EOF'" in line:
                skipping = True
            elif line == "EOF":
                skipping = False
            elif not skipping:
                outside_heredocs.append(line)
        commands = "\n".join(outside_heredocs)
        for forbidden in ("systemctl enable", "systemctl start", "iptables", "nft ", "ufw ", "openssl", "pve-firewall"):
            self.assertNotIn(forbidden, commands)



class RuntimePathHardeningTests(unittest.TestCase):
    def _material(self, root):
        secure = Path(root) / "secure"
        secure.mkdir(mode=0o700)
        files = []
        for name in ("server.crt", "server.key", "client-ca.crt"):
            path = secure / name
            path.write_text("test", encoding="utf-8")
            path.chmod(0o600)
            files.append(path)
        state = Path(root) / "state"
        state.mkdir(mode=0o700)
        return secure, files, state / "jobs.sqlite3"

    def _validate(self, db, cert, key, ca):
        with mock.patch.object(server.os, "geteuid", return_value=0):
            server.validate_runtime_paths(str(db), str(cert), str(key), str(ca))

    def test_rejects_symlinked_certificate_parent(self):
        with tempfile.TemporaryDirectory() as root:
            secure, files, db = self._material(root)
            alias = Path(root) / "cert-alias"
            alias.symlink_to(secure, target_is_directory=True)
            with self.assertRaisesRegex(RuntimeError, "symlink_invalid"):
                self._validate(db, alias / files[0].name, files[1], files[2])

    def test_rejects_symlinked_database_parent_before_creating_database(self):
        with tempfile.TemporaryDirectory() as root:
            secure, files, _ = self._material(root)
            destination = Path(root) / "redirected-state"
            destination.mkdir(mode=0o700)
            alias = Path(root) / "state-alias"
            alias.symlink_to(destination, target_is_directory=True)
            with self.assertRaisesRegex(RuntimeError, "symlink_invalid"):
                server._assert_no_symlink_components(alias / "jobs.sqlite3", "database_directory", allow_missing=True)
            self.assertFalse((destination / "jobs.sqlite3").exists())


if __name__ == "__main__":
    unittest.main()
