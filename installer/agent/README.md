# HIS host agent

**Status: implemented and covered by automated tests; deployment remains disabled pending mandatory disposable-Proxmox validation.**

The agent exposes a bounded HTTPS/mTLS API for a fixed set of read-only service status probes. It is not a general-purpose remote executor.

## Protocol and security boundary

- TLS requires a client certificate signed by the configured client CA.
- A client is accepted only when its certificate CN is explicitly allowlisted and it contains the matching URI SAN `urn:proxui:instance:<CN>`.
- Client identities can be revoked without restarting the agent by using the optional root-owned `HIS_ALLOWED_CLIENT_CN_FILE`; file errors fail closed.
- The API exposes only `GET /health`, `GET /capabilities`, `POST /jobs` and `GET /jobs/<uuid>`.
- The only accepted operation is `status`, for 13 fixed service identifiers.
- Requests have strict JSON schemas, duplicate-key rejection, size limits, timestamps, UUID request IDs and replay protection.
- Jobs are stored in a bounded SQLite queue with retention, worker limits and per-client rate limiting.
- Responses are bounded and normalized; command output and exception details are not returned.
- There is no remote shell, arbitrary command, caller-selected guest ID, path or service name.

## Fixed probes

The allowlist covers ProxUI, Docker VM power state, Docker Engine, Docker applications, SWAG, monitoring, DNS, mail, CrowdSec, Node, XMRig, AI and WireGuard. The SWAG status probe additionally reads `nginx -T` inside the pinned CT 101 and returns only bounded public `server_name` values plus bounded DNS SAN names and expiry metadata for certificates under the fixed Let's Encrypt live directory or SWAG's fixed default certificate path. Wildcard hostnames are preserved. Route-to-certificate coverage is reported only when the site file explicitly includes the fixed SWAG TLS configuration and exactly one allowlisted certificate is discoverable; otherwise coverage remains unknown. Route ownership is inferred only from a small allowlist of stable HIS-generated site filenames and the `webapp-*` pattern; all other or conflicting sources remain unassigned and mark the inventory partial. It does not return raw Nginx configuration, private keys, certificate contents or upstream configuration. Domain and certificate counts, command output and execution time are bounded; unavailable certificate metadata is reported as unknown.

Each service maps to a dedicated Python wrapper. The dispatcher uses fixed wrapper paths, argument arrays, `shell=False`, a minimal environment, bounded runtime/output and process-group cleanup. Guest IDs are fixed defaults with an optional root-owned JSON override file. The wrappers do not source the HIS installer or accept caller-controlled command arguments.

A successful status probe is not a complete application health check. In particular, guest-agent availability, Proxmox CLI behavior and service-specific checks must be verified against the actual Proxmox/guest versions.

## Lifecycle operation store V2 (not enabled)

`operation_store.py` provides a separate SQLite state machine for future lifecycle jobs. It is used by the dedicated read-only preflight route only; it does not dispatch lifecycle mutations. It enforces immutable manifest digests, narrow target/parameter schemas, cooperative cancellation states, bounded receipts and fail-closed recovery: a mutation interrupted while running becomes `reconciliation_required`, never `queued`. The current `job_store.py` remains dedicated to retry-safe, read-only status probes.

The separate `manifest_verifier.py` primitive validates strict Ed25519-signed manifests using OpenSSL and a root-owned public-key directory. Public keys use `<keyId>.pub.pem`; the ProxUI signing private key must never be copied to Proxmox. The verifier is connected to a guarded `POST /v2/operations` intake and `GET /v2/operations/{operationId}` read endpoint. Intake is disabled by default (`HIS_AGENT_V2_ENABLED=0`); enabling it requires a unique `HIS_AGENT_INSTANCE_ID` and a populated root-owned Ed25519 keyring. The generic `/v2/operations` intake remains accepted-only and never dispatches. The API also exposes cooperative cancellation: accepted/queued jobs are cancelled before dispatch, running jobs become `cancel_requested`, and terminal jobs cannot be cancelled. Interrupted running jobs become `reconciliation_required` on restart and are never requeued. The V1 capabilities response still advertises only `status`. `swag_preflight.py` adds a read-only live preflight for the `swag/reconfigure` intent. It calls the existing fixed status dispatcher only, requires the pinned CT ID and a running SWAG container, and rejects observations older than 15 seconds. Probe errors become `precondition_failed` with `effectState=not_started`.

The dedicated `POST /v2/preflight/swag/reconfigure` route is available only when both `HIS_AGENT_V2_ENABLED=1` and `HIS_AGENT_V2_PREFLIGHT_ENABLED=1` (default `0`). It accepts only a signed `swag/reconfigure` manifest whose exact target matches the root-owned local target file. The route invokes only the existing read-only SWAG status probe, persists a `preflight_passed`/failed/cancelled result with `effectState=not_started`, and uses an operation-specific claim so it cannot consume another queued operation. It does not start the generic V2 worker or register a mutating handler; it remains unavailable by default.

`preflight_config.py` loads the SWAG preflight target from a regular, root-owned file with mode 0600, exact JSON keys and a fixed CT identity. It rejects symlinks, relative paths, duplicate keys, oversized files and any caller-supplied extra fields. The loader is used at startup only when both V2 and the dedicated preflight flag are enabled.

`preflight_wrapper.py` provides a pure target-bound preflight factory. It matches the signed service/operation and the exact locally pinned server/guest/instance tuple, accepts no parameters, and returns `preflight_passed` with `effectState=not_started`. It performs no shell or installer action. `preflight_passed` is deliberately distinct from `succeeded`.

A dormant `operation_worker.py` framework now enforces a code-only handler registry: an unregistered service/operation fails before any effect, a wrapper exception becomes `reconciliation_required`, and cooperative cancellation is exposed to a wrapper callback. It is installed for testing but is not imported or started by `server.py`; the production handler registry remains empty. ProxUI now exposes an owner-scoped reconciliation history and an administrator-only decision endpoint. The endpoint validates a versioned postcondition receipt against the exact plan digest and target, records the actor and decision, and never starts a worker, retries an operation or releases a target lock. There is still no reviewed dispatch wrapper or mutation execution. The Python unit suite is run by the dedicated `HIS agent Python` CI job.

## Install (disabled by default)

From this directory on a disposable/pre-production Proxmox host:

```bash
sudo bash install.sh --install
```

The installer copies the agent and a hardened systemd unit, creates protected directories and a loopback-only environment file. It does **not** create certificates, open firewall ports, enable or start the service.

The service runs as root because the fixed Proxmox `pct` and `qm` commands require host privileges. The systemd unit applies filesystem, kernel, syscall, resource and address-family restrictions. This sandbox must be validated against real Proxmox commands before any activation.

## Certificates

Use the offline certificate issuer on a trusted administration workstation:

```bash
bash certificates/issue.sh --help
```

It creates separate Proxmox server and ProxUI client bundles from an offline CA. The CA private key must remain offline and is never copied into either bundle. See [certificates/README.md](certificates/README.md) for issuance, transfer, permissions, rotation and firewall instructions.

## Tests

Run from the installer directory:

```bash
python3 -m unittest discover -s agent/tests -v
```

The suite covers protocol validation, replay protection, durable jobs, worker/dispatch behavior, TLS client authentication, URI SAN identity, certificate issuance and bounded probes. CI also validates Bash syntax, the systemd unit, MANIFEST entries and monolithic build/split consistency.

These tests do not validate Proxmox CLI behavior under the systemd sandbox, firewall routing, guest-agent behavior or a live deployment.

## Mandatory pre-production gate

Before enabling the agent on any real host, follow [HIS_AGENT_PREPROD_VALIDATION.md](../docs/HIS_AGENT_PREPROD_VALIDATION.md) on a disposable Proxmox installation. Record platform versions, verify the sandbox and every probe, test positive and negative mTLS cases, restrict TCP/9443 to the ProxUI CT address, and document rollback.

Do not enable the agent on production until the complete procedure has passed and a human has explicitly approved activation.

### SWAG route DNS observations

The SWAG status wrapper performs at most 12 exact-hostname lookups with the Proxmox host's `getent ahosts` resolver. Wildcards and names beyond the quota remain `unknown`; resolver errors and timeouts also remain unknown. A definitive resolver no-record result is `unresolved`. The response contains only the status, never the resolved addresses or raw resolver output. This evidence describes the host resolver only and does not prove DNS behavior from LAN/WAN clients or from inside the SWAG container.
