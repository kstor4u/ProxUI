import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wrappers"))

from swag_status import ProbeError, certificate_covers, observe_route_dns, parse_nginx_inventory, probe, resolve_route_domain, run_fixed, unreferenced_certificate_paths


class SwagStatusTests(unittest.TestCase):
    @patch("swag_status.run_fixed")
    def test_stopped_ct_does_not_exec_inside_guest(self, run_mock):
        run_mock.return_value = "status: stopped"
        result = probe()
        self.assertEqual(result["state"], "stopped")
        self.assertNotIn("routeInventory", result)
        run_mock.assert_called_once_with(["/usr/sbin/pct", "status", "101"])

    @patch("swag_status.run_fixed")
    def test_running_ct_checks_routes_and_certificate_expiry(self, run_mock):
        run_mock.side_effect = [
            "status: running",
            "running",
            "# configuration file /config/nginx/site-confs/cloud.conf:\nserver {\n server_name app.example.com www.example.com;\n include /config/nginx/ssl.conf;\n ssl_certificate /config/etc/letsencrypt/live/example.com/fullchain.pem;\n}",
            ("192.0.2.10 STREAM app.example.com\n", 0),
            ("192.0.2.11 STREAM www.example.com\n", 0),
            "notAfter=Jun 21 00:00:00 2027 GMT\nX509v3 Subject Alternative Name:\n    DNS:app.example.com, DNS:www.example.com",
            "/config/etc/letsencrypt/live/orphan.example.net/fullchain.pem\n/config/etc/letsencrypt/live/example.com/fullchain.pem",
            "notAfter=Jun 21 00:00:00 2027 GMT\nX509v3 Subject Alternative Name:\n    DNS:orphan.example.net",
        ]
        result = probe()
        self.assertEqual(result["state"], "running")
        self.assertEqual(result["routeInventory"]["status"], "complete")
        self.assertEqual(result["routeInventory"]["domains"], ["app.example.com", "www.example.com"])
        self.assertEqual(result["routeInventory"]["certificates"][0]["name"], "example.com")
        self.assertEqual(result["routeInventory"]["certificates"][0]["domains"], ["app.example.com", "www.example.com"])\n        self.assertEqual(result["routeInventory"]["unreferencedCertificatesStatus"], "complete")\n        self.assertEqual(result["routeInventory"]["unreferencedCertificates"][0]["name"], "orphan.example.net")\n        self.assertEqual(result["routeInventory"]["unreferencedCertificates"][0]["domains"], ["orphan.example.net"])
        self.assertEqual(result["routeInventory"]["routes"][0]["certificateCoverage"], "covered")
        self.assertEqual(result["routeInventory"]["routes"][0]["dnsStatus"], "resolved")
        self.assertEqual(run_mock.call_args_list[1].args[0], [
            "/usr/sbin/pct", "exec", "101", "--",
            "/usr/bin/docker", "inspect", "--format", "{{.State.Status}}", "swag",
        ])
        self.assertEqual(run_mock.call_args_list[2].args[0][-2:], ["nginx", "-T"])
        self.assertEqual(run_mock.call_args_list[3].args[0], ["/usr/bin/getent", "ahosts", "app.example.com"])
        self.assertEqual(run_mock.call_args_list[4].args[0], ["/usr/bin/getent", "ahosts", "www.example.com"])

    @patch("swag_status.run_fixed")
    def test_route_dns_resolution_discards_addresses_and_distinguishes_not_found(self, run_mock):
        run_mock.side_effect = [("192.0.2.20 STREAM app.example.com", 0), ("", 2), ProbeError("probe_timeout")]
        self.assertEqual(resolve_route_domain("app.example.com"), "resolved")
        self.assertEqual(resolve_route_domain("missing.example.com"), "unresolved")
        self.assertEqual(resolve_route_domain("timeout.example.com"), "unknown")
        self.assertEqual(run_mock.call_args_list[0].args[0], ["/usr/bin/getent", "ahosts", "app.example.com"])
        self.assertTrue(all(call.kwargs.get("return_exit_code") is True for call in run_mock.call_args_list))

    @patch("swag_status.resolve_route_domain")
    def test_dns_observation_is_bounded_and_wildcards_remain_unknown(self, resolve_mock):
        resolve_mock.return_value = "resolved"
        routes = [{"domain": f"app{index}.example.com"} for index in range(14)]
        routes.append({"domain": "*.example.com"})
        observed, incomplete = observe_route_dns(routes)
        self.assertEqual(resolve_mock.call_count, 12)
        self.assertEqual(observed[0]["dnsStatus"], "resolved")
        self.assertEqual(observed[12]["dnsStatus"], "unknown")
        self.assertEqual(observed[-1]["dnsStatus"], "unknown")
        self.assertTrue(incomplete)

    @patch("swag_status.run_fixed")
    def test_unreferenced_certificate_paths_are_allowlisted_deduplicated_and_bounded(self, run_mock):
        run_mock.return_value = (
            "/config/etc/letsencrypt/live/unused.example.net/fullchain.pem\n"
            "/config/etc/letsencrypt/live/used.example.com/fullchain.pem\n"
            "/etc/ssl/private/secret.pem\n"
            "/config/etc/letsencrypt/live/invalid_name/fullchain.pem\n"
            "/config/etc/letsencrypt/live/unused.example.net/fullchain.pem\n"
        )
        paths, truncated = unreferenced_certificate_paths([
            ("used.example.com", "/config/etc/letsencrypt/live/used.example.com/fullchain.pem"),
        ])
        self.assertEqual(paths, [("unused.example.net", "/config/etc/letsencrypt/live/unused.example.net/fullchain.pem")])
        self.assertFalse(truncated)
        self.assertEqual(run_mock.call_args.args[0], [
            "/usr/sbin/pct", "exec", "101", "--", "/usr/bin/docker", "exec", "swag", "find",
            "/config/etc/letsencrypt/live", "-mindepth", "2", "-maxdepth", "2", "-name", "fullchain.pem", "-print",
        ])
        self.assertFalse(run_mock.call_args.kwargs.get("shell", False))

    def test_certificate_coverage_matches_exact_and_single_label_wildcards(self):
        self.assertTrue(certificate_covers("app.example.com", "*.example.com"))
        self.assertTrue(certificate_covers("app.example.com", "app.example.com"))
        self.assertFalse(certificate_covers("example.com", "*.example.com"))
        self.assertFalse(certificate_covers("deep.app.example.com", "*.example.com"))
        self.assertTrue(certificate_covers("*.example.com", "*.example.com"))
        self.assertFalse(certificate_covers("*.example.com", "example.com"))

    def test_parse_nginx_inventory_ignores_invalid_names_and_certificate_paths(self):
        config = (
            "server {\n"
            " server_name valid.example.com _ localhost *.wild.example.com $host;\n"
            " ssl_certificate /etc/ssl/private/untrusted.pem;\n"
            " ssl_certificate /config/etc/letsencrypt/live/valid.example.com/fullchain.pem;\n"
            " ssl_certificate /config/keys/letsencrypt/fullchain.pem;\n"
            "}\n"
        )
        domains, certificates, routes = parse_nginx_inventory(config)
        self.assertEqual(domains, ["*.wild.example.com", "valid.example.com"])
        self.assertEqual(certificates, [
            ("default", "/config/keys/letsencrypt/fullchain.pem"),
            ("valid.example.com", "/config/etc/letsencrypt/live/valid.example.com/fullchain.pem"),
        ])

    def test_maps_only_known_swag_site_files_to_services(self):
        config = (
            "# configuration file /config/nginx/site-confs/cloud.conf:\n"
            "server {\n server_name cloud.example.com;\n include /config/nginx/ssl.conf;\n }\n"
            "# configuration file /config/nginx/site-confs/webapp-42.conf:\n"
            "server {\n server_name app.example.com;\n include /config/nginx/ssl.conf;\n }\n"
            "# configuration file /config/nginx/site-confs/custom.example.com.conf:\n"
            "server {\n server_name custom.example.com;\n include /config/nginx/ssl.conf;\n }\n"
        )
        domains, _certificates, routes = parse_nginx_inventory(config)
        self.assertEqual(routes, [
            {"domain": "app.example.com", "serviceId": "webapps", "sslConfigured": True},
            {"domain": "cloud.example.com", "serviceId": "docker", "sslConfigured": True},
            {"domain": "custom.example.com", "serviceId": None, "sslConfigured": True},
        ])

    @patch("swag_status.run_fixed")
    def test_nginx_inventory_failure_does_not_hide_guest_status(self, run_mock):
        run_mock.side_effect = ["status: running", "running", ProbeError("probe_timeout")]
        result = probe()
        self.assertEqual(result["state"], "running")
        self.assertEqual(result["routeInventory"]["status"], "unavailable")
        self.assertEqual(result["routeInventory"]["error"], "probe_timeout")

    @patch("swag_status.run_fixed")
    def test_non_running_container_is_degraded(self, run_mock):
        run_mock.side_effect = ["status: running", "exited"]
        self.assertEqual(probe()["state"], "degraded")

    @patch("swag_status.run_fixed")
    def test_unknown_ct_state_fails_closed(self, run_mock):
        run_mock.return_value = "status: paused"
        with self.assertRaisesRegex(ProbeError, "guest_status_unrecognized"):
            probe()

    @patch("swag_status.run_fixed")
    def test_unknown_container_state_fails_closed(self, run_mock):
        run_mock.side_effect = ["status: running", "unexpected"]
        with self.assertRaisesRegex(ProbeError, "container_state_unrecognized"):
            probe()

    def test_run_fixed_bounds_stdout(self):
        with patch("swag_status.MAX_OUTPUT_BYTES", 32):
            with self.assertRaisesRegex(ProbeError, "probe_output_too_large"):
                run_fixed([sys.executable, "-c", "print('x' * 100)"])

    def test_run_fixed_enforces_timeout(self):
        with patch("swag_status.TIMEOUT_SECONDS", 0.1):
            with self.assertRaisesRegex(ProbeError, "probe_timeout"):
                run_fixed([sys.executable, "-c", "import time; time.sleep(2)"])

    def test_run_fixed_rejects_nonzero_exit(self):
        with self.assertRaisesRegex(ProbeError, "probe_command_failed"):
            run_fixed([sys.executable, "-c", "raise SystemExit(7)"])


if __name__ == "__main__":
    unittest.main()
