# WireGuard management — architecture decision

**Status:** accepted design; implementation not enabled  
**Scope:** host-level WireGuard management through the optional NetworkManager agent  
**Related:** [HOST_NETWORK_DESIGN.md](HOST_NETWORK_DESIGN.md), [WIFI_VPN_CAPTIVE_PORTAL.md](WIFI_VPN_CAPTIVE_PORTAL.md)

## Decision

WireGuard management is a separate capability from the existing read-only VPN status endpoint. The status endpoint remains diagnostic and must not gain side effects. Write operations will be introduced only through fixed, typed agent actions and a staged transaction with automatic rollback.

The first implementation tranche is deliberately limited to profile validation and secret-safe preparation. It must not activate a tunnel, alter routes, change the default gateway, or install a kill switch.

## Non-negotiable security properties

1. **Private keys never leave the host.** Generate keys on the host. A private key may be held briefly in process memory during generation/import and then written only to a mode-0600 credential file owned by the dedicated unprivileged `proxos-net-agent` service identity, or a NetworkManager secret store whose access controls have been verified. Never return private keys to the API or browser.
2. **No secret persistence in application storage.** Do not store private keys, preshared keys, full WireGuard configs, QR payloads, or credentials in MongoDB, audit logs, task history, telemetry, exception messages, or API responses. No secret-bearing request body may be logged.
3. **No shell execution.** Use a maintained D-Bus client and fixed NetworkManager interfaces. Never interpolate user input into a command, executable, path, D-Bus method, or arbitrary configuration file.
4. **Typed allowlists.** Accept only explicit fields: interface identifier, tunnel address/prefix, peer public key, endpoint host/port, allowed IP prefixes, and optional keepalive within documented bounds. Reject unknown keys and duplicate/conflicting values.
5. **No arbitrary routing.** The first release supports only explicitly supplied peer AllowedIPs. It must reject implicit default-route takeover (0.0.0.0/0 and ::/0) until a separately reviewed routing-policy feature exists.
6. **Admin-only and audited.** Every operation requires an authenticated administrator, CSRF protection, per-operation rate limits, and an audit event containing actor, action, result, and transaction ID—but no secrets or full profile.
7. **Fail closed.** Unsupported NetworkManager versions, missing permissions, invalid D-Bus replies, unavailable agent, or uncertain state result in an unavailable/error state, never a success fallback.

## Delivery sequence

### WG-1 — pure profile validation (no host mutation)

- Add a pure parser/validator with strict size and field-count limits.
- Validate WireGuard base64 public keys (32 decoded bytes), interface names, IPv4/IPv6 addresses and prefixes, endpoint host/port, and bounded keepalive.
- Reject private-key fields in all API-facing schemas; private keys are generated locally in a later tranche.
- Redact secret-shaped values from validation errors. Errors identify the field and rule, never echo the supplied value.
- Add adversarial tests for malformed base64, oversized input, duplicate fields, unknown fields, invalid prefixes, hostname/port edge cases, default routes, and accidental secret echo.
- Do not install dependencies or expose an endpoint that accepts secrets in this tranche.

### WG-2 — host-side key generation and protected storage

- Generate keys using Node's CSPRNG and native OpenSSL X25519 through `node:crypto`; apply WireGuard scalar clamping and verify RFC 7748 known-answer vectors. Do not implement curve arithmetic.
- Write credentials atomically beneath `/var/lib/proxos-network-agent/credentials`, owned by the dedicated unprivileged `proxos-net-agent` service identity, with directory mode 0700 and file mode 0600; reject symlinks and unexpected ownership/modes. Provision the parent with systemd `StateDirectory=proxos-network-agent` and `StateDirectoryMode=0700`; keep `ProtectSystem=strict` and do not run the whole agent as root.
- Never accept a caller-selected path. Never overwrite an existing identity without a separate explicit rotation workflow.
- Ensure temporary buffers and files are cleaned up on all error paths; document the limits of zeroization in a garbage-collected runtime.
- Verify that backups and diagnostics exclude credential contents.

### WG-3 — candidate profile and rollback transaction

- Snapshot the management path and create a NetworkManager checkpoint with a bounded automatic rollback timeout before staging a new profile.
- Stage the candidate profile in memory only, with autoconnect blocked; never write the private key to a NetworkManager keyfile.
- Persist only non-secret transaction metadata, checkpoint path and monotonic deadline using restrictive permissions.
- The NetworkManager checkpoint must roll back if the agent exits while NetworkManager remains running. On reboot, the in-memory candidate disappears; boot-time journal reconciliation must detect the changed boot ID and verify the management path before accepting new work.
- Keep the existing management path active. Do not change default routes.
- Require confirmation from a newly authenticated UI session over the candidate path before commit.
- On timeout, cancellation, agent restart, or failed connectivity check, invoke checkpoint rollback, verify the management path, and remove the candidate profile.
- If rollback fails, report a persistent actionable local-recovery state; never report success.

### WG-4 — explicit activation controls

- Add start/stop only after WG-1 through WG-3 and independent security review are complete.
- Require an explicit per-operation confirmation showing interface, peer label (non-secret), endpoint and allowed prefixes.
- Keep full-tunnel routing, default-route changes, DNS takeover and kill switch out of scope.
- Rate-limit changes and make operations idempotent with transaction receipts.

## Validation gates

- Unit tests use fake D-Bus and filesystem adapters; tests assert no shell process is spawned and no secret appears in logs, errors, receipts, or responses.
- Integration tests use a disposable Linux VM with a snapshot and console access. Verify apply, confirm, cancel, timeout, service restart, reboot recovery and rollback failure.
- Verify service-account ownership, modes, symlink rejection, atomic writes, cleanup, and backup exclusion for credential storage.
- Review exact NetworkManager/Polkit permissions for each supported distribution and version.
- Require an independent security review and explicit operator approval before enabling any write capability by default.

## Current implementation boundary

The shipped VPN endpoint reports only aggregate state and active tunnel count. WG-1 validation, WG-2 key-generation/storage primitives, and the WG-3 transaction state machine plus secret-free journal are implemented. No NetworkManager mutation workflow invokes them yet. The endpoint does not expose profiles, peer information, credentials, or write operations. This ADR does not change that boundary and does not claim that WireGuard management is enabled.
