# WireGuard WG-3 — candidate profile and rollback transaction

**Status:** WG-2 credential storage and the read-only WG-3 preflight are integrated. The transaction design below remains design-only: no checkpoint creation, profile staging, activation, or NetworkManager configuration write is connected to the agent. Implementation stays blocked until a concrete out-of-band management-path verifier, checkpoint lifecycle adapter, startup recovery wiring, and disposable-host validation are complete. This document does not enable host network writes.

## NetworkManager API contract

Use only the documented NetworkManager D-Bus API, after checking the runtime version and introspection data.

### Stage a profile in memory

- Use `org.freedesktop.NetworkManager.Settings.AddConnection2`.
- Require NetworkManager >= 1.20 and verify the method signature at runtime.
- Flags: `0x2 (in-memory)` plus `0x20 (block-autoconnect)`, combined as `0x22`.
- Never set `0x1 (to-disk)`; the profile and private key must not be persisted by NetworkManager.
- Do not stage the profile until the rollback checkpoint and durable transaction journal are in place. Then stage it with `AddConnection2` and activate it through the separate `ActivateConnection` method. Do not combine creation and activation in one call.
- Set `connection.autoconnect=false`; the block-autoconnect flag is an additional guard.
- Keep the private key in the dedicated host-agent credential store as the source of truth. The key may be supplied transiently to NetworkManager in a D-Bus message and held in NetworkManager memory while the profile is active. It must not be written to a keyfile, application database, log, receipt, task record, or telemetry.
- The agent must rehydrate an in-memory profile from the protected credential store after a NetworkManager restart only after startup reconciliation confirms no pending rollback transaction.

### WireGuard profile constraints

- Only the validated WG-1 profile schema may be translated into NetworkManager settings.
- Keep IPv4 and IPv6 automatic default-route behavior explicitly disabled.
- Reject every CIDR with prefix `/0`, regardless of its host bits, at validation and again at the NetworkManager adapter boundary. Also reject prefixes shorter than `/6`; with the 32-route limit this prevents a candidate from covering an entire address family through a collection of broad split routes.
- Keep DNS takeover, global DNS configuration, kill switch, fwmark routing, policy rules and full-tunnel behavior out of the first implementation.
- Compare every proposed AllowedIPs route with the current management path and reject overlaps that could displace the administrator's route.
- Use only explicit interface addresses and peer settings. Do not accept arbitrary NetworkManager setting names or D-Bus method names from the caller.
- The initial profile must not autoconnect. Activation is an explicit, separately authorized operation.

NetworkManager documents `wireguard.private-key` as a base64 256-bit key, and exposes `private-key-flags`. Candidate setting: use the system-managed/default secret flag only while the profile is explicitly in-memory; do not use `agent-owned` or `not-saved` without a separately designed secret-agent protocol. The profile must never be saved to disk. This assumption must be proven with a disposable-host test that inspects the on-disk connection directories before and after staging, activation, rollback and NetworkManager restart.

## Timed rollback checkpoint

Before any activation:

1. Re-read the current management interface, address, gateway, routes and connectivity status.
2. Resolve the exact NetworkManager device object path(s) involved. Never pass an empty device list to `CheckpointCreate`; an empty list means all devices.
3. Create a NetworkManager checkpoint with a non-zero rollback timeout (initial candidate: 120 seconds).
4. Use only the narrow rollback flags `DELETE_NEW_CONNECTIONS (0x02)` and `DISCONNECT_NEW_DEVICES (0x04)` where supported. Do not use `DESTROY_ALL (0x01)`, which destroys existing checkpoints.
5. Persist a transaction journal entry before staging or activating the candidate. It contains only transaction ID, profile UUID, device object paths, checkpoint object path, creation time, deadline, and state. It contains no private key, PSK, endpoint credential or other secret.
6. Stage the new in-memory profile with `AddConnection2` flags `0x22` (in-memory + block-autoconnect), so rollback's `DELETE_NEW_CONNECTIONS` flag can remove it.
7. Activate the staged profile with the separate `ActivateConnection` call.
8. Verify the expected tunnel state and management-path reachability through independent observations.
9. Require a second, explicit confirmation from a recently authenticated administrator before the deadline. The confirmation must be bound to the transaction, account, session and CSRF protection.
10. On confirmation, mark the transaction committed durably, then destroy the checkpoint. If confirmation is absent or any verification fails, invoke checkpoint rollback and verify that the management path is restored.

NetworkManager checkpoints provide an automatic rollback timeout and explicit rollback/destroy methods. `CheckpointRollback` returns a per-device result map; ProxUI treats rollback as verified only when every expected device returns `NM_ROLLBACK_RESULT_OK` and the independent management-path probe succeeds. They are the primary watchdog if the agent process exits while NetworkManager remains running. Checkpoints are NetworkManager runtime state, not the durable transaction journal; do not assume the checkpoint object survives a NetworkManager restart or reboot.

## Restart and crash recovery

- If the agent process restarts while NetworkManager is still running, it must read the journal and reconcile the checkpoint before accepting any new mutation. A still-pending transaction is rolled back; the agent must not extend its deadline.
- If NetworkManager restarts, an in-memory profile/checkpoint may disappear. Treat a missing checkpoint or profile as an interrupted transaction, never as a successful commit. Verify the management path, mark the transaction rolled back or unknown, and only then consider rehydrating a committed profile from the credential store.
- On host reboot, in-memory NetworkManager profiles are not restored from disk. A boot-time reconciliation step must inspect and close any pending journal entry before any profile rehydration.
- Journal writes must be atomic, fsynced, versioned and idempotent. Recovery must tolerate partial writes, missing D-Bus objects, expired deadlines and duplicate rollback attempts.
- The rollback path must be available independently of the frontend and backend. A browser tab, user session or ProxUI container restart must not cancel the NetworkManager checkpoint.
- Never let a successful HTTP response alone mark a transaction committed. Commit requires observed postconditions plus the explicit confirmation.

## Transaction state machine

`prepared → checkpointed → activating → awaiting_confirmation → committed`

Failure transitions:

- Any error before activation: remove any staged in-memory profile, destroy the checkpoint only after verifying no network state changed, and close the transaction.
- Activation failure or failed reachability probe: `rolling_back → rolled_back`.
- Deadline reached without confirmation: automatic checkpoint rollback, then `rolled_back`.
- Agent restart with pending journal: reconcile/rollback before accepting writes.
- Missing checkpoint/profile or inconclusive state: `unknown`; fail closed and require operator recovery rather than guessing.

## Security and test gates

1. D-Bus adapter uses a fixed allowlist of interfaces, methods, property names and setting keys; no shell, subprocess or arbitrary method dispatch.
2. The private key exists only in the credential store, a short-lived mutable buffer, the D-Bus call payload and NetworkManager memory. Redaction tests cover every error/log/audit path.
3. AddConnection2 is always called with exactly in-memory + block-autoconnect flags; tests reject to-disk and unknown flags.
4. Preflight rejects default/overbroad routes and AllowedIPs overlaps with the supplied management-path and endpoint routes. Live route collection must be completed before mutation is enabled; DNS takeover and automatic activation remain disabled.
5. Checkpoint timeout is non-zero and bounded; empty device list and DESTROY_ALL are rejected.
6. Simulate process crash, NetworkManager restart, host reboot, lost D-Bus connection, timeout, rollback failure, duplicate confirmation and concurrent transactions.
7. Verify on supported NetworkManager versions that the private key never appears in `/etc/NetworkManager/system-connections`, `/run/NetworkManager`, logs, support bundles or application backups.
8. A single active network mutation transaction is allowed per host. A second request is rejected until the first is committed or reconciled.
9. A separate review must approve the exact D-Bus permission/polkit boundary and the rollback implementation before any write capability is enabled.

## References

- NetworkManager Settings D-Bus API and AddConnection2 flags: https://www.networkmanager.dev/docs/api/latest/gdbus-org.freedesktop.NetworkManager.Settings.html
- NetworkManager checkpoint create/rollback/destroy API: https://networkmanager.dev/docs/api/latest/gdbus-org.freedesktop.NetworkManager.html
- NetworkManager WireGuard profile properties and secret flags: https://networkmanager.pages.freedesktop.org/NetworkManager/NetworkManager/nm-settings-dbus.html
- RFC 7748 X25519: https://www.rfc-editor.org/rfc/rfc7748

## Current boundary

The pure transaction state machine, secret-free durable journal, route-overlap preflight helper, and a read-only NetworkManager route snapshot are implemented. The host-agent exposes a bounded `/v1/routes` snapshot and the admin-only backend endpoint exposes it at `/api/host-network/routes`. The snapshot includes active-device connected prefixes, explicit RouteData prefixes and gateway/next-hop host routes; default routes are deliberately excluded while their next hops are retained. The backend rejects unavailable, partial, empty, malformed or oversized snapshots. The host-agent now exposes `POST /v1/wireguard/preflight` over its permission-protected Unix socket. It accepts only a strict secret-free WG-1 profile payload, requires a declared content length, rejects transfer encoding, and bounds the request body to 16 KiB. It obtains a fresh complete NetworkManager route snapshot, resolves every endpoint address to protected /32 or /128 host routes, and validates AllowedIPs against management and endpoint routes. The backend proxies this operation through the admin-only `POST /api/host-network/wireguard/preflight` endpoint, applies the network status rate limit, enforces the same secret-free top-level allowlist, bounds the response, and validates the host response schema. This remains a read-only preflight: it does not stage a profile, create a checkpoint, alter routes/DNS, or activate a tunnel. The helper must be run again immediately before any future staging. A watchdog orchestration module now arms a bounded monotonic deadline, recovers pending journal entries at startup, invokes an injected rollback adapter, and records `rolled_back` only when that adapter verifies restoration. Failed or inconclusive rollback is persisted as `unknown`. The watchdog now has a NetworkManager checkpoint rollback adapter that calls only the recorded checkpoint, requires an exact successful result for every original device, and then requires an injected independent management-path probe. Both pieces remain deliberately unconnected to production startup until a concrete out-of-band reachability verifier and the checkpoint creation/activation transaction are integrated. The D-Bus mutation adapter is still not enabled: no WireGuard profile is created, no NetworkManager write method is called, no route or DNS setting is changed, and no tunnel is activated.
