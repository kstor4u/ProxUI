# Host network management: proposal

**Status:** architecture and phased plan for issue #3. Read-only diagnostics are implemented as an optional agent and Compose overlay. The agent also exposes a bounded, read-only snapshot of active NetworkManager connected prefixes, explicit routes and gateway/next-hop host routes; the admin API rejects incomplete snapshots. A bounded Wi-Fi scan path is implemented but remains disabled by default pending the separate disposable-VM validation and explicit operator approval. No Wi-Fi profile/connection changes, VPN activation/deactivation or route changes are implemented. A separate read-only VPN summary reports only aggregate tunnel state and active tunnel count; it does not expose connection names, profiles, peer details or keys. The administrator status endpoint is limited to 30 requests per minute per client; Wi-Fi scans have separate agent and API limits.

## Scope and current deployment

The feature manages only the Linux machine that runs ProxOS. It does not configure Proxmox VE servers, guests, or the networks managed by Proxmox. The first supported host profile should be Linux with systemd and NetworkManager. Other operating systems, unsupported network managers, a missing agent, or a failed compatibility check must leave the feature unavailable and read-only.

Today the Vue application calls the Express API. The API owns session and role checks, validation, audit logging, MongoDB access, and Proxmox API calls. The Compose deployment keeps MongoDB private, exposes only the frontend on loopback, and runs backend and frontend as unprivileged containers with all Linux capabilities dropped. There is no host control service or host socket mount. The network feature therefore needs a new, explicit host boundary; it must not be added by granting the existing API container general host privileges.

## Proposed boundary

Keep the existing browser → Express API → adapter flow. Add a separate, optional TypeScript host agent installed as a systemd service on the ProxOS host. The agent talks to NetworkManager over its D-Bus API. It exposes a small, versioned request protocol over one Unix domain socket. It is not an HTTP proxy, shell, general D-Bus proxy, or Proxmox client.

The backend receives access to that socket through a read-only bind mount of a dedicated host runtime directory and one supplemental group. The directory is owned by the agent, contains only its socket, and is not writable by the backend. Compose does not use host networking, `privileged`, the Docker socket, `CAP_NET_ADMIN`, or broad host filesystem mounts. If the socket is absent or incompatible, the API reports the host feature as unavailable. Socket startup order and read-only bind-mount behavior must be proven in the deployment integration test before enabling the mount by default.

The agent runs under a dedicated unprivileged system account with no Linux capabilities. A narrow system D-Bus/Polkit policy grants only the NetworkManager operations the agent needs; the exact action set is a design-time validation item for supported NetworkManager versions. The service uses systemd sandboxing and resource limits. A compromised backend can still request the operations in the agent's fixed API, so those operations must remain narrow, admin-only, rate-limited, independently validated, and audited. This is a reduced, explicit capability boundary, not a claim that the backend is harmless if compromised.

The agent accepts only typed actions such as reading device state, scanning Wi-Fi, activating a validated Wi-Fi profile, or managing an explicitly configured WireGuard tunnel. It validates again even though the API validates. It never accepts a command, executable, path, D-Bus method, arbitrary profile blob, URL to fetch, or arbitrary route. Implementation should use a maintained Node.js D-Bus client selected after a small compatibility spike; do not construct shell commands. If a library cannot safely cover the needed NetworkManager operations, stop and revisit the agent implementation rather than falling back to arbitrary shell execution.

## Access, data and secrets

- All host network routes require an authenticated administrator session and the existing CSRF protections. Host-wide access is administrator-only; Proxmox server ownership is not used as a substitute for host authorization.
- The backend sends Wi-Fi credentials to the local agent only for the duration of a request. Neither backend nor agent logs, audit records, task history, API responses, or MongoDB retain or return them. The agent asks NetworkManager to store system profiles with restrictive permissions; secrets are never included in profile-list responses.
- For WireGuard, key generation should happen on the host. A private key stays in NetworkManager's protected profile or an agent-owned root-readable credential file. It is never returned to Vue or persisted in MongoDB. Imported keys, if later supported, are one-time inputs and follow the same redaction and storage rules.
- Audit records contain the acting ProxOS user, operation, interface/profile identifier, result and transaction identifier, but no passphrases, private keys, QR payloads, or complete NetworkManager profile.
- Host state is a property of the ProxOS installation, not an arbitrary user's Proxmox inventory. Do not expose host secrets or host configuration through non-admin overview endpoints.

## Disruption protection and recovery

Any change that can interrupt access to ProxOS uses a staged transaction. Keep the existing connection intact; create a candidate profile, apply it without making it the persistent boot default, and start an independent rollback deadline before activation. Require an authenticated administrator to confirm the new path from the UI before committing. If confirmation does not arrive, the agent restores the prior profile and removes the candidate. A cancel action rolls back immediately. A restart or reboot must not lose the deadline or leave the candidate as the persistent default; persist only the minimal transaction metadata with restrictive permissions and validate recovery behavior in a VM before release.

If ProxOS becomes unreachable, the user must be able to wait for automatic rollback or use local host recovery. The UI displays the deadline and does not report success until the agent confirms commit. Rollback status must be observable after connectivity returns. VPN routing is opt-in and explicit: the first WireGuard tranche does not silently replace the host default route or install a kill switch. Routing policy changes receive the same transaction, confirmation, and rollback treatment as Wi-Fi changes.

## Captive portal approach

Do not automate acceptance, solve challenges, replay credentials, or bypass a portal. Prefer NetworkManager's connectivity state to identify a captive portal and return a sanitized portal URL/status. A normal browser on the administrator's workstation does not share the ProxOS host's network path, so simply opening that URL there may not authenticate the host.

An interactive portal view therefore needs a separately reviewed, disposable browser component on the host egress path. It must not be an iframe in the main application, a general backend URL fetcher, or an unrestricted reverse proxy. It needs strict isolation from the API, Docker, MongoDB, Proxmox management ranges, host-local services and the agent socket; narrow egress controls; short-lived sessions; and no persistence of portal cookies or submitted credentials by ProxOS. Portal redirects and third-party identity providers make destination policy difficult. Treat that component as a design spike with a security review and a manual local-browser fallback; do not ship it until isolation can be demonstrated. If a safe boundary cannot be demonstrated, defer interactive portal rendering and keep detection/status read-only.

## Delivery plan

Each stage is a separate reviewable PR. Do not combine Wi-Fi, portal browser, and VPN into one implementation.

1. **Agent foundation and read-only diagnostics.** Select and pin the D-Bus client; document supported host versions; install the unprivileged systemd service and narrow D-Bus policy; add a versioned Unix-socket protocol; return compatibility, NetworkManager, interface and connectivity status only. Keep the feature disabled when prerequisites are absent. No profile writes or route changes.
2. **VPN status (read-only).** The agent reads NetworkManager's active-connection metadata and returns only `connected`, `connecting`, `disconnecting` or `disconnected`, plus an aggregate active tunnel count. It never reads profile settings, peer details or secret properties. This is diagnostic only and does not start or stop tunnels.\n3. **Protected route discovery (read-only).** The agent reads only NetworkManager IPv4/IPv6 AddressData, RouteData and Gateway properties from active devices. Default routes are omitted from protected CIDRs while their next hops are retained as host routes. The snapshot is bounded, secret-free, and marked partial when any active device cannot be inspected. The backend accepts only complete, non-empty, schema-validated snapshots and exposes them to administrators at `/api/host-network/routes`. WireGuard endpoint DNS resolution and integration into candidate preflight remain separate steps.\n4. **Wi-Fi scan (read-only).** The code adds sanitized SSID/BSSID/signal/frequency/security results, validates interface identifiers, waits for NetworkManager's scan completion, applies a per-interface 30-second agent cooldown and a five-request-per-minute API limit. It is disabled by default and may be enabled only for the separate disposable-VM validation in [HOST_NETWORK_WIFI_SCAN_VALIDATION.md](HOST_NETWORK_WIFI_SCAN_VALIDATION.md), followed by explicit operator approval. Saved-profile inventory remains deferred; no profile or credential data is exposed.
5. **Wi-Fi connect/disconnect and rollback.** Add the staged transaction, deadline, confirmation, cancellation and crash/reboot recovery before enabling any connection change. Use mocked D-Bus tests in CI and a disposable Linux VM for manual system integration. Never run network-changing tests on a developer machine or CI runner.
6. **Captive portal detection and assisted authentication.** First ship detection and status only. Separately prototype the isolated browser boundary described above; proceed to an interactive experience only after redirect/egress isolation, credential handling, and recovery are reviewed.
7. **WireGuard.** Add a constrained profile model, host-side key handling, explicit routing policy, status and start/stop actions. Keep full-tunnel routing and kill-switch behavior outside the first iteration; later policy changes require their own explicit design and rollback review.
8. **OpenVPN (optional).** Reassess demand, host prerequisites, profile/parser risk and maintenance burden after WireGuard. It is not a prerequisite for the first release.

## Verification gates

- Unit tests use a fake NetworkManager/D-Bus client and verify allowlists, malformed responses, credential redaction, admin access, audit behavior, request bounds and rate limits.
- Integration tests run against a fake D-Bus service or disposable Linux VM. They must never change the CI runner or developer host network.
- Transaction tests cover confirmation, cancel, timeout, agent restart, host reboot, rollback failure, and unavailable ProxOS connectivity. A rollback failure must raise an actionable local recovery status and must not be reported as success.
- Deployment tests verify that only the intended socket is reachable from the backend, the mount is not writable, frontend/MongoDB cannot reach it, and current container hardening remains in force.
- Before enabling write operations, review the exact D-Bus/Polkit permissions, supported NetworkManager versions, secret storage, threat model, local recovery instructions and VM test results.

## Open decisions before implementation

- Confirm the supported Linux distributions and NetworkManager versions; systemd and NetworkManager should be declared initial prerequisites.
- Validate the maintained TypeScript D-Bus client against supported NetworkManager versions and its system-bus security behavior.
- Prove the Unix-socket mount and group permissions in Compose without broadening the backend's filesystem or capabilities.
- Choose the transaction watchdog/recovery mechanism and prove it survives agent restart and host reboot before the first write operation.
- Decide whether captive portal interaction can meet isolation requirements. Detection-only is the safe fallback.
- Define the least-privilege NetworkManager D-Bus/Polkit action set and which administrators can operate this single host.
