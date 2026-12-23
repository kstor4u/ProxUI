import json
import sys
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import dispatch


def request(**overrides):
    value = {
        "schemaVersion": 1,
        "requestId": str(uuid.uuid4()),
        "serviceId": "swag",
        "operation": "status",
    }
    value.update(overrides)
    return json.dumps(value).encode()


def fake_result(service_id="swag", guest_id=101, observed="2026-12-21T10:00:00Z"):
    return {
        "schemaVersion": 1, "serviceId": service_id, "operation": "status",
        "guestId": guest_id, "state": "running", "components": [], "observedAt": observed,
    }


class ResultCacheTests(unittest.TestCase):
    def setUp(self):
        dispatch.clear_result_cache()
        self.addCleanup(dispatch.clear_result_cache)

    def test_second_request_within_ttl_reuses_result_with_its_own_request_id(self):
        with patch.dict("os.environ", {"HIS_AGENT_RESULT_CACHE_SECONDS": "30"}), \
                patch.object(dispatch, "_run_wrapper", return_value=fake_result()) as run:
            first = dispatch.dispatch(request())
            second = dispatch.dispatch(request())
        self.assertEqual(run.call_count, 1)
        self.assertNotEqual(first["requestId"], second["requestId"])
        self.assertEqual(first["result"], second["result"])

    def test_cache_is_per_service_and_can_be_disabled(self):
        with patch.dict("os.environ", {"HIS_AGENT_RESULT_CACHE_SECONDS": "30"}), \
                patch.object(dispatch, "_run_wrapper", side_effect=lambda sid: fake_result(sid, dispatch.EXPECTED_GUEST_IDS[sid])) as run:
            dispatch.dispatch(request(serviceId="swag"))
            dispatch.dispatch(request(serviceId="dns"))
        self.assertEqual(run.call_count, 2)
        with patch.dict("os.environ", {"HIS_AGENT_RESULT_CACHE_SECONDS": "0"}), \
                patch.object(dispatch, "_run_wrapper", return_value=fake_result()) as run:
            dispatch.dispatch(request())
            dispatch.dispatch(request())
        self.assertEqual(run.call_count, 2)

    def test_failures_are_not_cached_and_mutation_cannot_poison_cache(self):
        with patch.dict("os.environ", {"HIS_AGENT_RESULT_CACHE_SECONDS": "30"}):
            with patch.object(dispatch, "_run_wrapper", side_effect=dispatch.DispatchError("wrapper_failed")):
                with self.assertRaises(dispatch.DispatchError):
                    dispatch.dispatch(request())
            with patch.object(dispatch, "_run_wrapper", return_value=fake_result()) as run:
                first = dispatch.dispatch(request())
                first["result"]["state"] = "failed"
                second = dispatch.dispatch(request())
        self.assertEqual(run.call_count, 1)
        self.assertEqual(second["result"]["state"], "running")

    def test_probes_on_one_guest_never_overlap(self):
        import threading
        active, peak = [0], [0]
        lock = threading.Lock()

        def slow(service_id):
            with lock:
                active[0] += 1
                peak[0] = max(peak[0], active[0])
            time.sleep(0.05)
            with lock:
                active[0] -= 1
            return fake_result(service_id, dispatch.EXPECTED_GUEST_IDS[service_id])

        with patch.dict("os.environ", {"HIS_AGENT_RESULT_CACHE_SECONDS": "0"}), \
                patch.object(dispatch, "_run_wrapper", side_effect=slow):
            threads = [threading.Thread(target=dispatch.dispatch, args=(request(serviceId=sid),))
                       for sid in ("docker", "docker-engine", "docker-apps")]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
        self.assertEqual(peak[0], 1)


class GuestIdTests(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "guest-ids.json"
        import os
        patcher = patch.object(dispatch, "GUEST_IDS_REQUIRED_UID", os.geteuid())
        patcher.start()
        self.addCleanup(patcher.stop)

    def write(self, text, mode=0o600):
        self.path.write_text(text, encoding="utf-8")
        self.path.chmod(mode)

    def ids(self):
        with patch.dict("os.environ", {"HIS_AGENT_GUEST_IDS_FILE": str(self.path)}):
            return dispatch._guest_ids()

    def test_defaults_without_a_file(self):
        with patch.dict("os.environ", {}, clear=False):
            import os
            os.environ.pop("HIS_AGENT_GUEST_IDS_FILE", None)
            self.assertEqual(dispatch._guest_ids(), dispatch.EXPECTED_GUEST_IDS)

    def test_file_overrides_selected_services(self):
        self.write('{"swag": 201, "crowdsec": 201}')
        ids = self.ids()
        self.assertEqual(ids["swag"], 201)
        self.assertEqual(ids["crowdsec"], 201)
        self.assertEqual(ids["dns"], dispatch.EXPECTED_GUEST_IDS["dns"])

    def test_invalid_files_fail_closed(self):
        for text in ('{"unknown": 200}', '{"swag": "201"}', '{"swag": true}', '{"swag": 5}',
                     '{"swag": 201, "swag": 202}', '[1]', 'not json'):
            self.write(text)
            with self.assertRaisesRegex(dispatch.DispatchError, "guest_ids_invalid"):
                self.ids()
        self.write('{"swag": 201}', mode=0o666)
        with self.assertRaisesRegex(dispatch.DispatchError, "guest_ids_invalid"):
            self.ids()

    def test_wrapper_result_is_checked_against_the_override(self):
        self.write('{"swag": 201}')
        with patch.dict("os.environ", {"HIS_AGENT_GUEST_IDS_FILE": str(self.path)}):
            dispatch._validate_result(fake_result("swag", 201), "swag")
            with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_guest_id_invalid"):
                dispatch._validate_result(fake_result("swag", 101), "swag")


class DispatcherTests(unittest.TestCase):
    def test_accepts_known_status_request(self):
        parsed = dispatch.parse_request(request())
        self.assertEqual(parsed["serviceId"], "swag")

    def test_rejects_unknown_service(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "service_not_allowed"):
            dispatch.parse_request(request(serviceId="arbitrary"))

    def test_rejects_unknown_operation(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "operation_not_allowed"):
            dispatch.parse_request(request(operation="restart"))

    def test_rejects_extra_parameters(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "request_shape_invalid"):
            dispatch.parse_request(request(parameters={"command": "id"}))

    def test_rejects_invalid_uuid(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "request_id_invalid"):
            dispatch.parse_request(request(requestId="not-a-uuid"))

    def test_rejects_duplicate_json_keys(self):
        raw = b'{"schemaVersion":1,"requestId":"00000000-0000-4000-8000-000000000000","serviceId":"swag","serviceId":"ai","operation":"status"}'
        with self.assertRaisesRegex(dispatch.DispatchError, "duplicate_json_key"):
            dispatch.parse_request(raw)

    def test_rejects_oversized_request(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "request_size_invalid"):
            dispatch.parse_request(b"x" * (dispatch.MAX_REQUEST_BYTES + 1))

    def test_dispatch_returns_request_correlation(self):
        expected = {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running", "components": [],
            "observedAt": "2026-12-21T00:00:00+00:00",
        }
        raw = request()
        with patch.object(dispatch, "_run_wrapper", return_value=expected):
            response = dispatch.dispatch(raw)
        self.assertEqual(response["requestId"], json.loads(raw)["requestId"])
        self.assertEqual(response["result"], expected)

    def test_accepts_bounded_swag_route_inventory(self):
        result = {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running", "components": [],
            "observedAt": "2026-12-21T00:00:00+00:00",
            "routeInventory": {
                "status": "complete",
                "domains": ["*.example.com", "app.example.com"],
                "routes": [{"domain": "app.example.com", "serviceId": "docker", "certificateCoverage": "covered", "dnsStatus": "resolved"}],
                "certificates": [{"name": "default", "expiresAt": "2027-06-21T00:00:00+00:00", "state": "valid", "domains": ["app.example.com", "*.example.com"]}],
            },
        }
        dispatch._validate_result(result, "swag")

    def test_accepts_bounded_unreferenced_certificate_inventory(self):
        result = {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running", "components": [],
            "observedAt": "2026-12-21T00:00:00+00:00",
            "routeInventory": {
                "status": "partial", "domains": [], "certificates": [],
                "unreferencedCertificatesStatus": "complete",
                "unreferencedCertificates": [{
                    "name": "orphan.example.net", "expiresAt": "2027-06-21T00:00:00+00:00",
                    "state": "valid", "domains": ["orphan.example.net"],
                }],
            },
        }
        dispatch._validate_result(result, "swag")

    def test_rejects_unpaired_unreferenced_certificate_fields(self):
        result = {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running", "components": [],
            "observedAt": "2026-12-21T00:00:00+00:00",
            "routeInventory": {
                "status": "partial", "domains": [], "certificates": [],
                "unreferencedCertificatesStatus": "complete",
            },
        }
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_route_inventory_invalid"):
            dispatch._validate_result(result, "swag")

    def test_rejects_unknown_swag_route_service_mapping(self):
        result = {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running", "components": [],
            "observedAt": "2026-12-21T00:00:00+00:00",
            "routeInventory": {
                "status": "partial", "domains": ["app.example.com"],
                "routes": [{"domain": "app.example.com", "serviceId": "shell"}],
                "certificates": [],
            },
        }
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_route_inventory_invalid"):
            dispatch._validate_result(result, "swag")

    def test_rejects_invalid_swag_dns_status(self):
        result = {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running", "components": [],
            "observedAt": "2026-12-21T00:00:00+00:00",
            "routeInventory": {
                "status": "partial", "domains": ["app.example.com"],
                "routes": [{"domain": "app.example.com", "serviceId": "docker", "certificateCoverage": "covered", "dnsStatus": "shell"}],
                "certificates": [],
            },
        }
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_route_inventory_invalid"):
            dispatch._validate_result(result, "swag")

    def test_rejects_route_inventory_for_other_services(self):
        result = {
            "schemaVersion": 1, "serviceId": "ai", "operation": "status",
            "guestId": 111, "state": "running", "components": [],
            "observedAt": "2026-12-21T00:00:00+00:00",
            "routeInventory": {"status": "complete", "domains": [], "certificates": []},
        }
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_response_shape_invalid"):
            dispatch._validate_result(result, "ai")

    def test_rejects_invalid_swag_route_domain(self):
        result = {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running", "components": [],
            "observedAt": "2026-12-21T00:00:00+00:00",
            "routeInventory": {"status": "complete", "domains": ["https://evil.example"], "certificates": []},
        }
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_route_inventory_invalid"):
            dispatch._validate_result(result, "swag")

    def test_rejects_wrong_wrapper_identity(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_response_identity_invalid"):
            dispatch._validate_result({
                "schemaVersion": 1, "serviceId": "ai", "operation": "status",
                "guestId": 101, "state": "running", "components": [],
                "observedAt": "2026-12-21T00:00:00+00:00",
            }, "swag")

    def test_rejects_non_string_component_state(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_component_invalid"):
            dispatch._validate_result({
                "schemaVersion": 1, "serviceId": "swag", "operation": "status",
                "guestId": 101, "state": "running",
                "components": [{"name": "swag", "state": {"unexpected": True}}],
                "observedAt": "2026-12-21T00:00:00+00:00",
            }, "swag")

    def test_rejects_boolean_schema_version(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_response_identity_invalid"):
            dispatch._validate_result({
                "schemaVersion": True, "serviceId": "swag", "operation": "status",
                "guestId": 101, "state": "running", "components": [],
                "observedAt": "2026-12-21T00:00:00+00:00",
            }, "swag")

    def test_rejects_unexpected_guest_id(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_guest_id_invalid"):
            dispatch._validate_result({
                "schemaVersion": 1, "serviceId": "swag", "operation": "status",
                "guestId": 999, "state": "running", "components": [],
                "observedAt": "2026-12-21T00:00:00+00:00",
            }, "swag")

    def test_rejects_arbitrary_component_state(self):
        with self.assertRaisesRegex(dispatch.DispatchError, "wrapper_component_invalid"):
            dispatch._validate_result({
                "schemaVersion": 1, "serviceId": "swag", "operation": "status",
                "guestId": 101, "state": "running",
                "components": [{"name": "swag", "state": "execute"}],
                "observedAt": "2026-12-21T00:00:00+00:00",
            }, "swag")


if __name__ == "__main__":
    unittest.main()


class StaticExecutionBoundaryTests(unittest.TestCase):
    def assert_source_has_safe_execution_boundary(self, source_text, filename):
        import ast

        tree = ast.parse(source_text, filename=filename)
        module_aliases = {}
        imported_aliases = {}

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    bound_name = alias.asname or alias.name.split(".", 1)[0]
                    module_aliases[bound_name] = alias.name
            elif isinstance(node, ast.ImportFrom):
                module = node.module or ""
                for alias in node.names:
                    imported_aliases[alias.asname or alias.name] = (module, alias.name)

        forbidden_os_calls = {"system", "popen", "popen2", "popen3", "popen4"}
        forbidden_subprocess_calls = {"getoutput", "getstatusoutput"}

        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue

            module = None
            name = None
            if isinstance(node.func, ast.Name):
                name = node.func.id
                imported = imported_aliases.get(name)
                if imported:
                    module, name = imported
                elif name in {"eval", "exec", "__import__"}:
                    self.fail(f"{filename} uses forbidden dynamic execution/import {name}")
            elif isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name):
                module = module_aliases.get(node.func.value.id, node.func.value.id)
                name = node.func.attr
                if module == "builtins" and name in {"eval", "exec", "__import__"}:
                    self.fail(f"{filename} uses forbidden builtins.{name}")
                if module == "importlib" and name == "import_module":
                    self.fail(f"{filename} uses forbidden dynamic importlib.import_module")

            if module == "os" and name in forbidden_os_calls:
                self.fail(f"{filename} uses forbidden os.{name}")
            if module == "subprocess" and name in forbidden_subprocess_calls:
                self.fail(f"{filename} uses forbidden subprocess.{name}")

            if module == "subprocess" and name == "Popen":
                shell = next((keyword.value for keyword in node.keywords if keyword.arg == "shell"), None)
                self.assertIsNotNone(shell, f"{filename} must explicitly set shell=False")
                self.assertIsInstance(shell, ast.Constant)
                self.assertIs(shell.value, False, f"{filename} must not enable shell execution")

            if module == "subprocess":
                shell = next((keyword.value for keyword in node.keywords if keyword.arg == "shell"), None)
                if shell is not None:
                    self.assertIsInstance(shell, ast.Constant)
                    self.assertIs(shell.value, False, f"{filename} must not enable shell execution")

    def test_dispatcher_and_fixed_wrappers_never_enable_shell_execution(self):
        agent_dir = Path(dispatch.__file__).resolve().parent
        sources = [agent_dir / "dispatch.py", *sorted((agent_dir / "wrappers").glob("*.py"))]
        for source in sources:
            self.assert_source_has_safe_execution_boundary(source.read_text(encoding="utf-8"), source.name)

    def test_rejects_aliased_module_and_imported_execution_apis(self):
        forbidden_sources = [
            "import os as operating_system\\noperating_system.system('id')",
            "import subprocess as process\\nprocess.Popen(['id'], shell=True)",
            "from os import system as run_command\\nrun_command('id')",
            "from subprocess import Popen as Process\\nProcess(['id'], shell=True)",
            "import builtins as runtime\\nruntime.exec('print(1)')",
            "from builtins import eval as evaluate\\nevaluate('1 + 1')",
            "import importlib\\nimportlib.import_module('os')",
            "__import__('os')",
        ]
        for index, source in enumerate(forbidden_sources):
            with self.subTest(index=index):
                with self.assertRaises(AssertionError):
                    self.assert_source_has_safe_execution_boundary(source, f"synthetic-{index}.py")

    def test_accepts_explicit_shell_false_through_aliased_subprocess_module(self):
        self.assert_source_has_safe_execution_boundary(
            "import subprocess as process\\nprocess.Popen(['pct', 'list'], shell=False)",
            "safe-aliased-subprocess.py",
        )

    def test_systemd_unit_uses_supported_executable_conditions(self):
        agent_dir = Path(dispatch.__file__).resolve().parent
        unit = (agent_dir / "systemd" / "his-agent.service").read_text(encoding="utf-8")
        conditions = {
            line.split("=", 1)[1]
            for line in unit.splitlines()
            if line.startswith("ConditionFileIsExecutable=")
        }
        self.assertEqual(conditions, {"/usr/bin/python3", "/usr/sbin/pct", "/usr/sbin/qm"})
        self.assertNotIn("ConditionPathIsExecutable=", unit)
