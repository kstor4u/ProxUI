import base64
import http.client
import json
import os
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from server import AgentHandler, AgentHTTPServer, AllowedClients, RateLimiter, build_tls_context
from operation_store import OperationStore, manifest_digest
from manifest_verifier import canonical_manifest_payload
from swag_preflight import build_swag_reconfigure_preflight


class FakeStore:
    def __init__(self):
        self.jobs = {}
        self.last_enqueue = None

    def enqueue(self, request, digest, dispatch_payload):
        self.last_enqueue = (request, digest, dispatch_payload)
        job_id = str(uuid.uuid4())
        job = {
            "jobId": job_id,
            "requestId": request["requestId"],
            "serviceId": request["serviceId"],
            "operation": request["operation"],
            "status": "queued",
            "createdAt": datetime.now(timezone.utc).isoformat(),
            "updatedAt": datetime.now(timezone.utc).isoformat(),
        }
        self.jobs[job_id] = job
        return job, True

    def get(self, job_id):
        return self.jobs.get(job_id)


class MTLSAgentIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        cls.directory = Path(cls.temp_dir.name)
        cls._create_certificates()
        cls._create_v2_signing_key()
        cls.server_context = build_tls_context(
            str(cls.directory / "ca.crt"),
            str(cls.directory / "server.crt"),
            str(cls.directory / "server.key"),
        )
        cls.client_context = cls._client_context("client")
        cls.unauthorized_context = cls._client_context("unauthorized")
        cls.nosan_context = cls._client_context("nosan")

    @classmethod
    def tearDownClass(cls):
        cls.temp_dir.cleanup()

    @classmethod
    def _run_openssl(cls, *args):
        subprocess.run(
            ["openssl", *args],
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

    @classmethod
    def _create_certificates(cls):
        ca_key = cls.directory / "ca.key"
        ca_cert = cls.directory / "ca.crt"
        cls._run_openssl(
            "req", "-x509", "-newkey", "rsa:2048", "-nodes",
            "-keyout", str(ca_key), "-out", str(ca_cert), "-days", "2",
            "-subj", "/CN=HIS Agent Integration Test CA",
            "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0",
            "-addext", "keyUsage=critical,keyCertSign,cRLSign",
        )

        server_key = cls.directory / "server.key"
        server_csr = cls.directory / "server.csr"
        server_cert = cls.directory / "server.crt"
        cls._run_openssl(
            "req", "-newkey", "rsa:2048", "-nodes",
            "-keyout", str(server_key), "-out", str(server_csr),
            "-subj", "/CN=his-agent-test",
        )
        server_ext = cls.directory / "server.ext"
        server_ext.write_text(
            "basicConstraints=critical,CA:FALSE\n"
            "keyUsage=critical,digitalSignature,keyEncipherment\n"
            "extendedKeyUsage=serverAuth\n"
            "subjectAltName=IP:127.0.0.1\n",
            encoding="utf-8",
        )
        cls._run_openssl(
            "x509", "-req", "-in", str(server_csr), "-CA", str(ca_cert),
            "-CAkey", str(ca_key), "-CAcreateserial", "-out", str(server_cert),
            "-days", "2", "-sha256", "-extfile", str(server_ext),
        )

        for cn, stem, san in (
            ("proxui-test", "client", "subjectAltName=URI:urn:proxui:instance:proxui-test\n"),
            ("not-allowlisted", "unauthorized", "subjectAltName=URI:urn:proxui:instance:not-allowlisted\n"),
            # Same CN as the allowlisted client but no URI SAN: must be refused.
            ("proxui-test", "nosan", ""),
        ):
            key = cls.directory / (stem + ".key")
            csr = cls.directory / (stem + ".csr")
            cert = cls.directory / (stem + ".crt")
            ext = cls.directory / (stem + ".ext")
            cls._run_openssl(
                "req", "-newkey", "rsa:2048", "-nodes",
                "-keyout", str(key), "-out", str(csr),
                "-subj", "/CN=" + cn,
            )
            ext.write_text(
                "basicConstraints=critical,CA:FALSE\n"
                "keyUsage=critical,digitalSignature,keyEncipherment\n"
                "extendedKeyUsage=clientAuth\n" + san,
                encoding="utf-8",
            )
            cls._run_openssl(
                "x509", "-req", "-in", str(csr), "-CA", str(ca_cert),
                "-CAkey", str(ca_key), "-CAcreateserial", "-out", str(cert),
                "-days", "2", "-sha256", "-extfile", str(ext),
            )

    @classmethod
    def _create_v2_signing_key(cls):
        cls.v2_key_directory = cls.directory / "v2-keys"
        cls.v2_key_directory.mkdir(mode=0o700)
        cls.v2_private_key = cls.directory / "v2-private.pem"
        cls.v2_public_key = cls.v2_key_directory / "proxui-test-2026.pub.pem"
        cls._run_openssl("genpkey", "-algorithm", "ED25519", "-out", str(cls.v2_private_key))
        cls._run_openssl("pkey", "-in", str(cls.v2_private_key), "-pubout", "-out", str(cls.v2_public_key))
        cls.v2_public_key.chmod(0o644)

    @classmethod
    def _client_context(cls, stem):
        context = ssl.create_default_context(
            ssl.Purpose.SERVER_AUTH,
            cafile=str(cls.directory / "ca.crt"),
        )
        context.load_cert_chain(
            certfile=str(cls.directory / (stem + ".crt")),
            keyfile=str(cls.directory / (stem + ".key")),
        )
        return context

    def setUp(self):
        self.store = FakeStore()
        self.v2_temp = tempfile.TemporaryDirectory()
        self.v2_store = OperationStore(Path(self.v2_temp.name) / "operations.sqlite3")
        self.httpd = AgentHTTPServer(("127.0.0.1", 0), AgentHandler)
        self.httpd.allowed_client_cns = {"proxui-test"}
        self.httpd.store = self.store
        self.httpd.v2_enabled = False
        self.httpd.v2_store = self.v2_store
        self.httpd.v2_key_directory = self.v2_key_directory
        self.httpd.v2_audience = "proxui-test-agent"
        self.httpd.v2_required_uid = os.geteuid()
        self.httpd.preflight_enabled = False
        self.httpd.preflight_target = None
        self.httpd.preflight_handler = None
        self.httpd.socket = self.server_context.wrap_socket(
            self.httpd.socket,
            server_side=True,
            do_handshake_on_connect=False,
        )
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.httpd.server_address[1]

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=2)
        self.v2_temp.cleanup()

    def request(self, method, path, *, context=None, body=None, headers=None):
        connection = http.client.HTTPSConnection(
            "127.0.0.1",
            self.port,
            context=context or self.client_context,
            timeout=3,
        )
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            raw = response.read()
            return response.status, json.loads(raw.decode("utf-8")) if raw else None
        finally:
            connection.close()

    def test_health_and_capabilities_require_allowlisted_mtls_client(self):
        status, health = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(health, {"status": "ok", "protocolVersion": 1})

        status, capabilities = self.request("GET", "/capabilities")
        self.assertEqual(status, 200)
        self.assertEqual(capabilities["protocolVersion"], 1)
        self.assertEqual(capabilities["operations"], ["status"])
        self.assertEqual(len(capabilities["services"]), 13)

    def test_rejects_valid_ca_client_with_unallowlisted_common_name(self):
        status, payload = self.request(
            "GET",
            "/health",
            context=self.unauthorized_context,
        )
        self.assertEqual(status, 403)
        self.assertEqual(payload["error"], "client_certificate_not_allowed")

    def test_rejects_allowlisted_common_name_without_matching_uri_san(self):
        status, payload = self.request("GET", "/health", context=self.nosan_context)
        self.assertEqual(status, 403)
        self.assertEqual(payload["error"], "client_certificate_not_allowed")

    def test_rate_limit_answers_429_with_retry_after(self):
        self.httpd.rate_limiter = RateLimiter(2, clock=lambda: 0.0)
        self.assertEqual(self.request("GET", "/health")[0], 200)
        self.assertEqual(self.request("GET", "/health")[0], 200)
        status, payload = self.request("GET", "/health")
        self.assertEqual(status, 429)
        self.assertEqual(payload["error"], "rate_limited")

    def test_revoking_a_cn_in_the_allowlist_file_takes_effect_immediately(self):
        import os
        allow_file = self.directory / "allowed-clients"
        allow_file.write_text("proxui-test\n", encoding="utf-8")
        allow_file.chmod(0o600)
        self.httpd.allowed_client_cns = AllowedClients(set(), str(allow_file), required_uid=os.geteuid())
        self.assertEqual(self.request("GET", "/health")[0], 200)
        allow_file.write_text("someone-else\n", encoding="utf-8")
        status, payload = self.request("GET", "/health")
        self.assertEqual(status, 403)
        self.assertEqual(payload["error"], "client_certificate_not_allowed")

    def _issue(self, stem, ca_stem, cn):
        key, csr, cert, ext = (self.directory / (stem + suffix) for suffix in (".key", ".csr", ".crt", ".ext"))
        self._run_openssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", str(key), "-out", str(csr), "-subj", "/CN=" + cn)
        ext.write_text("extendedKeyUsage=clientAuth\nsubjectAltName=URI:urn:proxui:instance:" + cn + "\n", encoding="utf-8")
        self._run_openssl(
            "x509", "-req", "-in", str(csr), "-CA", str(self.directory / (ca_stem + ".crt")),
            "-CAkey", str(self.directory / (ca_stem + ".key")), "-CAcreateserial",
            "-out", str(cert), "-days", "2", "-sha256", "-extfile", str(ext),
        )
        return self._client_context(stem)

    def test_rotated_certificate_with_the_same_identity_is_accepted(self):
        rotated = self._issue("rotated", "ca", "proxui-test")
        self.assertEqual(self.request("GET", "/health", context=rotated)[0], 200)

    def test_same_identity_from_an_untrusted_ca_is_refused(self):
        self._run_openssl(
            "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(self.directory / "rogue-ca.key"),
            "-out", str(self.directory / "rogue-ca.crt"), "-days", "2", "-subj", "/CN=Rogue CA",
        )
        rogue = self._issue("rogue", "rogue-ca", "proxui-test")
        with self.assertRaises((ssl.SSLError, ConnectionError, http.client.HTTPException)):
            self.request("GET", "/health", context=rogue)

    def test_requires_a_client_certificate_during_tls_handshake(self):
        context = ssl.create_default_context(
            ssl.Purpose.SERVER_AUTH,
            cafile=str(self.directory / "ca.crt"),
        )
        connection = http.client.HTTPSConnection(
            "127.0.0.1", self.port, context=context, timeout=3
        )
        try:
            with self.assertRaises((ssl.SSLError, OSError, http.client.HTTPException)):
                connection.request("GET", "/health")
                connection.getresponse()
        finally:
            connection.close()

    def test_submits_and_polls_a_read_only_status_job(self):
        request_id = str(uuid.uuid4())
        payload = json.dumps({
            "protocolVersion": 1,
            "requestId": request_id,
            "issuedAt": datetime.now(timezone.utc).isoformat(),
            "serviceId": "swag",
            "operation": "status",
        }, separators=(",", ":"))
        status, job = self.request(
            "POST",
            "/jobs",
            body=payload,
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 202)
        self.assertEqual(job["status"], "queued")
        self.assertEqual(job["requestId"], request_id)
        self.assertEqual(self.store.last_enqueue[0]["serviceId"], "swag")
        self.assertIn(b'"operation":"status"', self.store.last_enqueue[2])

        status, fetched = self.request("GET", "/jobs/" + job["jobId"])
        self.assertEqual(status, 200)
        self.assertEqual(fetched["jobId"], job["jobId"])

    def test_rejects_non_json_and_query_string_requests(self):
        status, payload = self.request(
            "POST",
            "/jobs",
            body="{}",
            headers={"Content-Type": "text/plain"},
        )
        self.assertEqual(status, 415)
        self.assertEqual(payload["error"], "content_type_unsupported")

        status, payload = self.request("GET", "/health?debug=1")
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "query_not_allowed")

    def test_rejects_install_operation_even_with_valid_mtls(self):
        payload = json.dumps({
            "protocolVersion": 1,
            "requestId": str(uuid.uuid4()),
            "issuedAt": datetime.now(timezone.utc).isoformat(),
            "serviceId": "swag",
            "operation": "install",
        }, separators=(",", ":"))
        status, response = self.request(
            "POST",
            "/jobs",
            body=payload,
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 400)
        self.assertEqual(response["error"], "operation_not_allowed")

    def signed_v2_manifest(self, **overrides):
        now = datetime.now(timezone.utc)
        manifest = {
            "protocolVersion": 2,
            "issuer": "proxui",
            "audience": "proxui-test-agent",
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
        manifest.update(overrides)
        payload_path = Path(self.v2_temp.name) / (str(uuid.uuid4()) + ".json")
        signature_path = payload_path.with_suffix(".sig")
        payload_path.write_bytes(canonical_manifest_payload(manifest))
        subprocess.run(
            [
                "openssl", "pkeyutl", "-sign", "-inkey", str(self.v2_private_key),
                "-rawin", "-in", str(payload_path), "-out", str(signature_path),
            ],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5,
        )
        manifest["signature"] = base64.b64encode(signature_path.read_bytes()).decode("ascii")
        payload_path.unlink(missing_ok=True)
        signature_path.unlink(missing_ok=True)
        return manifest

    def enable_v2(self):
        self.httpd.v2_enabled = True

    def post_v2(self, manifest):
        return self.request(
            "POST", "/v2/operations",
            body=json.dumps(manifest, separators=(",", ":")),
            headers={"Content-Type": "application/json"},
        )

    def preflight_target(self):
        return {
            "serverId": "c" * 24,
            "guestType": "ct",
            "guestId": 101,
            "instanceId": "swag-main",
        }

    def enable_preflight(self, *, status_probe=None):
        self.enable_v2()
        self.httpd.preflight_enabled = True
        self.httpd.preflight_target = self.preflight_target()
        observation = {
            "schemaVersion": 1,
            "serviceId": "swag",
            "operation": "status",
            "guestId": 101,
            "state": "running",
            "components": [{"name": "swag", "state": "running"}],
            "observedAt": datetime.now(timezone.utc).isoformat(),
        }
        self.httpd.preflight_handler = build_swag_reconfigure_preflight(
            self.preflight_target(),
            status_probe=status_probe or (lambda: observation),
        )

    def post_preflight(self, manifest):
        return self.request(
            "POST", "/v2/preflight/swag/reconfigure",
            body=json.dumps(manifest, separators=(",", ":")),
            headers={"Content-Type": "application/json"},
        )

    def test_swag_preflight_route_is_disabled_by_default(self):
        manifest = self.signed_v2_manifest(
            serviceId="swag", operation="reconfigure", target=self.preflight_target(),
        )
        status, response = self.post_preflight(manifest)
        self.assertEqual(status, 404)
        self.assertEqual(response["error"], "not_found")

    def test_swag_preflight_uses_only_pinned_target_and_read_only_status(self):
        calls = []
        self.enable_preflight(status_probe=lambda: (calls.append("status") or {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running",
            "components": [{"name": "swag", "state": "running"}],
            "observedAt": datetime.now(timezone.utc).isoformat(),
        }))
        manifest = self.signed_v2_manifest(
            serviceId="swag", operation="reconfigure", target=self.preflight_target(),
        )
        status, operation = self.post_preflight(manifest)
        self.assertEqual(status, 200)
        self.assertEqual(operation["status"], "preflight_passed")
        self.assertEqual(operation["receipt"]["effectState"], "not_started")
        self.assertEqual(operation["receipt"]["receiptCode"], "swag_live_status_running")
        self.assertEqual(calls, ["status"])
        self.assertIsNone(self.v2_store.claim_next())

    def test_swag_preflight_rejects_target_mismatch_before_acceptance(self):
        self.enable_preflight()
        wrong = dict(self.preflight_target(), guestId=102)
        manifest = self.signed_v2_manifest(
            serviceId="swag", operation="reconfigure", target=wrong,
        )
        status, response = self.post_preflight(manifest)
        self.assertEqual(status, 403)
        self.assertEqual(response["error"], "preflight_target_mismatch")
        self.assertIsNone(self.v2_store.get(manifest["operationId"]))

    def test_swag_preflight_rejects_other_service_or_operation(self):
        self.enable_preflight()
        for overrides in (
            {"serviceId": "docker", "operation": "reconfigure"},
            {"serviceId": "swag", "operation": "install"},
        ):
            with self.subTest(overrides=overrides):
                manifest = self.signed_v2_manifest(**overrides, target=self.preflight_target())
                status, response = self.post_preflight(manifest)
                self.assertEqual(status, 400)
                self.assertEqual(response["error"], "preflight_operation_not_allowed")

    def test_swag_preflight_probe_failure_is_not_started(self):
        self.enable_preflight(status_probe=lambda: (_ for _ in ()).throw(RuntimeError("private detail")))
        manifest = self.signed_v2_manifest(
            serviceId="swag", operation="reconfigure", target=self.preflight_target(),
        )
        status, operation = self.post_preflight(manifest)
        self.assertEqual(status, 200)
        self.assertEqual(operation["status"], "failed")
        self.assertEqual(operation["error"], "precondition_failed")
        self.assertEqual(operation["receipt"]["effectState"], "not_started")
        self.assertNotIn("private", json.dumps(operation))

    def test_swag_preflight_rejects_tampered_signature(self):
        self.enable_preflight()
        manifest = self.signed_v2_manifest(
            serviceId="swag", operation="reconfigure", target=self.preflight_target(),
        )
        manifest["target"]["guestId"] = 102
        status, response = self.post_preflight(manifest)
        self.assertEqual(status, 400)
        self.assertEqual(response["error"], "signature_invalid")

    def test_swag_preflight_honors_cooperative_cancellation(self):
        manifest = self.signed_v2_manifest(
            serviceId="swag", operation="reconfigure", target=self.preflight_target(),
        )
        observation = {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running",
            "components": [{"name": "swag", "state": "running"}],
            "observedAt": datetime.now(timezone.utc).isoformat(),
        }

        def cancel_during_probe():
            self.v2_store.request_cancel(manifest["operationId"])
            return observation

        self.enable_preflight(status_probe=cancel_during_probe)
        status, operation = self.post_preflight(manifest)
        self.assertEqual(status, 200)
        self.assertEqual(operation["status"], "cancelled")
        self.assertEqual(operation["receipt"]["effectState"], "not_started")

    def test_swag_preflight_replay_returns_persisted_result_without_second_probe(self):
        calls = []
        self.enable_preflight(status_probe=lambda: (calls.append("status") or {
            "schemaVersion": 1, "serviceId": "swag", "operation": "status",
            "guestId": 101, "state": "running",
            "components": [{"name": "swag", "state": "running"}],
            "observedAt": datetime.now(timezone.utc).isoformat(),
        }))
        manifest = self.signed_v2_manifest(
            serviceId="swag", operation="reconfigure", target=self.preflight_target(),
        )
        self.assertEqual(self.post_preflight(manifest)[0], 200)
        status, repeated = self.post_preflight(manifest)
        self.assertEqual(status, 200)
        self.assertEqual(repeated["status"], "preflight_passed")
        self.assertEqual(calls, ["status"])

    def test_swag_preflight_claims_only_its_operation(self):
        self.enable_preflight()
        unrelated = self.signed_v2_manifest()
        self.v2_store.accept(unrelated, manifest_digest(unrelated))
        self.v2_store.queue(unrelated["operationId"])
        manifest = self.signed_v2_manifest(
            serviceId="swag", operation="reconfigure", target=self.preflight_target(),
        )
        self.assertEqual(self.post_preflight(manifest)[0], 200)
        self.assertEqual(self.v2_store.get(unrelated["operationId"])["status"], "queued")

    def test_v2_operation_intake_is_disabled_by_default(self):
        manifest = self.signed_v2_manifest()
        status, response = self.post_v2(manifest)
        self.assertEqual(status, 404)
        self.assertEqual(response["error"], "not_found")

    def test_v2_accepts_signed_manifest_and_exposes_only_public_state(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest()
        status, operation = self.post_v2(manifest)
        self.assertEqual(status, 202)
        self.assertEqual(operation["status"], "accepted")
        self.assertNotIn("manifest", operation)
        self.assertIsNone(self.v2_store.claim_next())

        status, fetched = self.request("GET", "/v2/operations/" + manifest["operationId"])
        self.assertEqual(status, 200)
        self.assertEqual(fetched["status"], "accepted")

    def test_v2_exact_replay_is_idempotent(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest()
        self.assertEqual(self.post_v2(manifest)[0], 202)
        status, duplicate = self.post_v2(manifest)
        self.assertEqual(status, 200)
        self.assertEqual(duplicate["operationId"], manifest["operationId"])

    def test_v2_nonce_replay_with_new_operation_id_is_rejected(self):
        self.enable_v2()
        first = self.signed_v2_manifest()
        self.assertEqual(self.post_v2(first)[0], 202)
        second = self.signed_v2_manifest(nonce=first["nonce"])
        status, response = self.post_v2(second)
        self.assertEqual(status, 409)
        self.assertEqual(response["error"], "manifest_nonce_reused")

    def test_v2_tampered_signature_is_rejected(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest()
        manifest["target"]["guestId"] = 102
        status, response = self.post_v2(manifest)
        self.assertEqual(status, 400)
        self.assertEqual(response["error"], "signature_invalid")

    def test_v2_wrong_audience_is_rejected(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest(audience="another-agent")
        status, response = self.post_v2(manifest)
        self.assertEqual(status, 400)
        self.assertEqual(response["error"], "manifest_audience_mismatch")

    def test_v2_duplicate_json_keys_are_rejected(self):
        self.enable_v2()
        status, response = self.request(
            "POST", "/v2/operations",
            body='{"protocolVersion":2,"protocolVersion":2}',
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 400)
        self.assertEqual(response["error"], "manifest_invalid")

    def test_v2_manifest_with_parameters_is_rejected(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest(parameters={"shell": "uptime"})
        status, response = self.post_v2(manifest)
        self.assertEqual(status, 400)
        self.assertEqual(response["error"], "parameters_not_enabled")

    def test_v2_unknown_operation_id_is_not_found(self):
        self.enable_v2()
        status, response = self.request("GET", "/v2/operations/" + str(uuid.uuid4()))
        self.assertEqual(status, 404)
        self.assertEqual(response["error"], "operation_not_found")


    def cancel_v2(self, operation_id, *, body=None, headers=None):
        return self.request(
            "POST", "/v2/operations/" + operation_id + "/cancel",
            body=body, headers=headers,
        )

    def test_v2_cancel_acceptance_before_queue(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest()
        self.assertEqual(self.post_v2(manifest)[0], 202)
        status, cancelled = self.cancel_v2(manifest["operationId"])
        self.assertEqual(status, 200)
        self.assertEqual(cancelled["status"], "cancelled")
        status, repeated = self.cancel_v2(manifest["operationId"])
        self.assertEqual(status, 200)
        self.assertEqual(repeated["status"], "cancelled")
        self.assertIsNone(self.v2_store.claim_next())

    def test_v2_cancel_queued_operation_prevents_claim(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest()
        self.assertEqual(self.post_v2(manifest)[0], 202)
        self.v2_store.queue(manifest["operationId"])
        status, cancelled = self.cancel_v2(manifest["operationId"])
        self.assertEqual(status, 200)
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertIsNone(self.v2_store.claim_next())

    def test_v2_cancel_running_operation_is_cooperative(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest()
        self.assertEqual(self.post_v2(manifest)[0], 202)
        self.v2_store.queue(manifest["operationId"])
        self.assertEqual(self.v2_store.claim_next()["status"], "running")
        status, requested = self.cancel_v2(manifest["operationId"])
        self.assertEqual(status, 200)
        self.assertEqual(requested["status"], "cancel_requested")
        self.assertEqual(self.v2_store.get(manifest["operationId"])["status"], "cancel_requested")

    def test_v2_cancel_terminal_operation_is_rejected(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest()
        self.assertEqual(self.post_v2(manifest)[0], 202)
        self.v2_store.queue(manifest["operationId"])
        self.v2_store.claim_next()
        self.v2_store.finish(
            manifest["operationId"],
            "succeeded",
            receipt={
                "effectState": "verified",
                "receiptCode": "postconditions_verified",
                "observedAt": datetime.now(timezone.utc).isoformat(),
            },
        )
        status, response = self.cancel_v2(manifest["operationId"])
        self.assertEqual(status, 409)
        self.assertEqual(response["error"], "operation_transition_conflict")

    def test_v2_cancel_rejects_request_body(self):
        self.enable_v2()
        manifest = self.signed_v2_manifest()
        self.assertEqual(self.post_v2(manifest)[0], 202)
        status, response = self.cancel_v2(
            manifest["operationId"], body="{}", headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 400)
        self.assertEqual(response["error"], "cancel_body_not_allowed")



if __name__ == "__main__":
    unittest.main()
