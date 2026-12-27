# HIS mTLS agent — pre-production validation plan

This procedure is the mandatory gate before enabling the host agent on any real Proxmox node. CI verifies code and simulated behavior; it does not validate Proxmox CLI behavior under the systemd sandbox, the host firewall, or real mTLS routing.

**Do not run this first on the production Proxmox host.** Use a disposable/pre-production Proxmox installation with representative test guests and no valuable data. Record the exact Proxmox VE, Debian, kernel, systemd, Python and QEMU guest-agent versions used.

## 1. Preconditions and installation review

- [ ] The HIS mTLS protocol, systemd installer, certificate issuer and integration tests are merged.
- [ ] The ProxUI mTLS client is merged but remains disabled until its certificate files and all `HIS_AGENT_*` values are explicitly configured.
- [ ] A dedicated CA has been created on a trusted administration workstation. Its private key is encrypted, backed up securely and kept offline.
- [ ] Server and client leaf certificates were issued with separate EKUs; the server certificate contains the exact Proxmox host IP as an IP SAN.
- [ ] The ProxUI client certificate has a unique CN. That exact CN is configured in `HIS_ALLOWED_CLIENT_CN`.
- [ ] Server private key is root-owned mode 0600. The host CA certificate and server certificate are root-owned and not writable by group/other.
- [ ] ProxUI client files are owned by UID 1000 in the ProxUI CT; client key mode is 0600 and the mounted directory is mode 0700.
- [ ] The ProxUI Compose overlay is optional and is not part of the default stack.
- [ ] TCP/9443 is not exposed to the Internet or the general LAN.

Install the agent files on the disposable Proxmox host:

```bash
sudo bash agent/install.sh --install
```

The installer must leave the service disabled and stopped. Review `/etc/his-agent/agent.env`, certificate paths and file permissions manually. Keep `HIS_AGENT_BIND=127.0.0.1` until the host firewall rule is prepared.

## 2. Validate systemd restrictions before enabling

Run the static checks:

```bash
sudo systemd-analyze verify /etc/systemd/system/his-agent.service
sudo systemd-analyze security his-agent.service
systemctl is-enabled his-agent.service
systemctl is-active his-agent.service
```

The expected initial service state is disabled/inactive. Review the unit and verify that:
- `/opt/his/agent` and `/etc/his-agent` are read-only to the service;
- only `/var/lib/his-agent` is writable for the persistent job database;
- the database directory is root-owned mode 0700 and the database file is root-owned mode 0600;
- `NoNewPrivileges`, filesystem/kernel restrictions, address-family restrictions and resource limits are active;
- the process runs as root only because the fixed Proxmox `pct`/`qm` commands require host privileges.

**High-risk compatibility checks:** `ProtectControlGroups=true`, `ProtectSystem=strict`, `PrivateTmp=true` and the read-only filesystem policy may affect `pct`, `qm`, QEMU guest-agent sockets or Proxmox lock paths. Do not weaken the unit broadly if a command fails. Identify the exact required path/capability, make the smallest reviewed exception, and rerun the complete matrix.

## 3. Network and listener validation

Before starting the service:
1. Set `HIS_AGENT_BIND` to the intended private Proxmox host IPv4 address, not `0.0.0.0`.
2. Configure the host firewall to allow TCP/9443 only from the exact ProxUI CT IP.
3. Confirm no other host or LAN address is allowed.
4. Confirm `HIS_ALLOWED_CLIENT_CN` contains only the unique ProxUI client CN.

After the explicit human GO to start on the disposable host:

```bash
sudo systemctl enable --now his-agent.service
sudo systemctl status --no-pager his-agent.service
sudo journalctl -u his-agent.service -n 100 --no-pager
sudo ss -lntp | grep ':9443'
```

Verify the listener is bound only to the intended private host IP and port 9443. If it binds to loopback, all-interface wildcard, an unexpected address, or a second port, stop the test and investigate.

## 4. mTLS handshake from the ProxUI CT

From the ProxUI CT, using its mounted certificate bundle:

```bash
curl --fail --silent --show-error \
  --cacert /run/secrets/his-agent/ca.crt \
  --cert /run/secrets/his-agent/client.crt \
  --key /run/secrets/his-agent/client.key \
  https://<PROXMOX_PRIVATE_IPV4>:9443/health

curl --fail --silent --show-error \
  --cacert /run/secrets/his-agent/ca.crt \
  --cert /run/secrets/his-agent/client.crt \
  --key /run/secrets/his-agent/client.key \
  https://<PROXMOX_PRIVATE_IPV4>:9443/capabilities
```

Expected:
- `/health` returns protocol version 1 and status `ok`.
- `/capabilities` lists only operation `status` and the fixed 13-service allowlist.
- TLS hostname/IP validation succeeds using the configured CA and server IP SAN.

Negative checks:
- [ ] No client certificate: TLS handshake fails.
- [ ] Client certificate signed by an untrusted CA: TLS handshake fails.
- [ ] Client certificate signed by the trusted CA but with a CN not in the allowlist: HTTP 403.
- [ ] Request from a source address other than the ProxUI CT: blocked by firewall.
- [ ] HTTP/plaintext, DNS names, redirects and non-9443 endpoints are not used by ProxUI.

## 5. Exercise one read-only job end to end

Create a single status request from the ProxUI CT. Use a fresh UUID and UTC timestamp:

```bash
REQUEST_ID="$(cat /proc/sys/kernel/random/uuid)"
ISSUED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat > /tmp/his-status-request.json <<EOF
{"protocolVersion":1,"requestId":"$REQUEST_ID","issuedAt":"$ISSUED_AT","serviceId":"swag","operation":"status"}
EOF

curl --fail --silent --show-error \
  --cacert /run/secrets/his-agent/ca.crt \
  --cert /run/secrets/his-agent/client.crt \
  --key /run/secrets/his-agent/client.key \
  -H 'Content-Type: application/json' \
  --data-binary @/tmp/his-status-request.json \
  https://<PROXMOX_PRIVATE_IPV4>:9443/jobs
```

Record the returned `jobId`, then poll:

```bash
curl --fail --silent --show-error \
  --cacert /run/secrets/his-agent/ca.crt \
  --cert /run/secrets/his-agent/client.crt \
  --key /run/secrets/his-agent/client.key \
  https://<PROXMOX_PRIVATE_IPV4>:9443/jobs/<JOB_UUID>
```

Expected progression: `queued` → `running` → `succeeded` or `failed`. A successful result contains only the normalized status schema; it must not contain command output, environment variables, tokens, private keys, IP inventories or logs.

Idempotency checks:
- [ ] Resubmit the exact same request file: the API returns the same job ID and does not enqueue a second execution.
- [ ] Reuse the same request ID with a different body: request is rejected as `request_id_reused`.
- [ ] Restart the agent while a read-only job is running: after restart, the job is safely requeued and eventually completes.
- [ ] Completed jobs remain queryable until their documented retention expiry.

## 6. Negative protocol and authorization tests

All of these must fail closed:

| Test | Expected result |
|---|---|
| Unknown service ID | HTTP 400 |
| Operation `install`, `reconfigure` or `remove` | HTTP 400 |
| Extra JSON field or duplicate JSON key | HTTP 400 |
| Missing/invalid timestamp or timestamp outside 60 seconds | HTTP 400 |
| Request body over 4096 bytes | HTTP 400 |
| Non-JSON content type | HTTP 415 |
| Query string on endpoint | HTTP 400 |
| Request ID reused with a different body | HTTP 409 |
| Pending/running queue reaches 128 jobs | HTTP 409 |
| Unknown job UUID | HTTP 404 |
| Client CN not allowlisted | HTTP 403 |

Confirm the service does not log request bodies, certificate private material, command output or exception text. Check that the SQLite database, WAL and SHM files remain inside the root-only state directory.

## 7. Validate all fixed probes under the systemd sandbox

Run each service status probe against a representative disposable guest. Do not skip a probe because its guest is stopped; stopped-guest behavior must be verified too.

- [ ] `proxui` — CT 114 and the fixed ProxUI Compose components.
- [ ] `docker` — VM 103 power state.
- [ ] `docker-engine` — Docker daemon state via QEMU guest agent.
- [ ] `docker-apps` — only the fixed Compose files and known service names.
- [ ] `swag` — CT 101 and the fixed SWAG container.
- [ ] `monitor` — CT 110 and fixed monitoring services.
- [ ] `dns` — CT 109 AdGuardHome service state.
- [ ] `mail` — CT 108 fixed mail Compose service.
- [ ] `crowdsec` — embedded container state only.
- [ ] `node` — CT 107 fixed Node/Mongo services.
- [ ] `xmrig` — CT 105 systemd unit state.
- [ ] `ai` — CT 111 Ollama and Open WebUI service state.
- [ ] `wireguard` — CT 106 unit state only; no peer, key or traffic details.

The 13 probes must not create guests, install packages, change configurations, restart services, alter firewall/network state, read secrets or execute user-provided shell. The Docker app probe reports only its fixed allowlisted component states. Portal, ARR, Maps, Files and dynamic Webapps are not remotely probed in this tranche.

## 8. ProxUI interface and role checks

With all five `HIS_AGENT_*` variables configured and the optional Compose overlay mounted, restart the ProxUI backend and verify:

- [ ] `GET /api/his/services` reports `statusReady: true` and keeps `executionReady: false`.
- [ ] An administrator sees status controls only for services advertised by the agent.
- [ ] Status submission returns a job and the UI polls until a terminal state.
- [ ] A non-administrator cannot submit or poll HIS jobs.
- [ ] Catalogue users cannot trigger installation, reconfiguration, removal or arbitrary commands.
- [ ] If the agent is unavailable, the catalogue remains usable and reports status unavailable.
- [ ] If mTLS settings are empty, the default deployment remains disconnected and no listener is contacted.

## 9. Stop conditions and rollback

Stop and record NO-GO if:
- any status probe fails only when the systemd sandbox is active;
- any request can invoke an operation other than `status`;
- the listener is reachable from outside the allowed ProxUI CT address;
- a client without an allowed certificate can access an endpoint;
- secrets or raw command output appear in API responses or logs;
- any guest, service, network or firewall state changes during a status request;
- job deduplication, persistence or output bounds fail.

Rollback on the disposable host:
```bash
sudo systemctl disable --now his-agent.service
sudo systemctl status --no-pager his-agent.service
```

Remove the TCP/9443 firewall allowance, restore `HIS_AGENT_BIND=127.0.0.1`, clear the ProxUI `HIS_AGENT_*` values and restart the backend. Preserve logs and test artifacts for investigation, but never retain private keys in the test report.

## 10. GO/NO-GO record

Record the tested Proxmox VE version, Debian/kernel/systemd/Python versions, guest-agent versions, firewall rule, certificate issuer/expiry and test results for all 13 probes. A human must explicitly approve the exact tested environment before any production enablement.

Passing CI or this disposable test plan is not blanket approval for future mutation operations. Every future HIS write operation requires a separate protocol, authorization, audit, confirmation, rollback and test review.


## 11. Optional V2 SWAG preflight gate (not a mutation path)

The dedicated SWAG preflight is a separate, read-only path. It must not be treated as permission to execute a lifecycle operation. It is unavailable unless both flags are explicitly enabled:

- `HIS_AGENT_V2_ENABLED=1`
- `HIS_AGENT_V2_PREFLIGHT_ENABLED=1` (default `0`)

The installer leaves both flags disabled. Keep them disabled until the V2 signing keyring, ProxUI client identity, target mapping and disposable-host review are complete. Enabling the preflight flag while V2 is disabled must prevent agent startup.

### Root-owned target identity

The only target is loaded at agent startup from `/etc/his-agent/preflight-target.json` (or the explicitly configured absolute path in `HIS_AGENT_PREFLIGHT_TARGET_FILE`). The file must be a regular, root-owned file with mode `0600`, no symlink, and exactly these JSON fields:

```json
{
  "serverId": "<24-character ProxUI server ObjectId>",
  "guestType": "ct",
  "guestId": 101,
  "instanceId": "<exact SWAG runtime instance ID>"
}
```

The values above are a schema example only. Do not copy them as live configuration. Obtain the server ID and runtime identity from the reviewed ProxUI inventory; confirm the SWAG CT ID on the disposable host. Do not add `parentInstanceId`, command fields, parameters or caller-selected target data.

Create the file only after independent verification of all four values:

```bash
sudo install -o root -g root -m 0600 /dev/null /etc/his-agent/preflight-target.json
sudoedit /etc/his-agent/preflight-target.json
sudo stat -c '%U:%G %a %F' /etc/his-agent/preflight-target.json
```

Expected ownership/mode/type: `root:root 600 regular file`. The loader rejects relative paths, symlinks, non-regular files, other owners, broader permissions, duplicate JSON keys, oversized input and target fields outside the strict schema.

### Request and response contract

The only accepted route is:

```text
POST /v2/preflight/swag/reconfigure
```

It requires the existing mTLS client allowlist plus a valid Ed25519-signed V2 manifest. The signed manifest must identify `serviceId=swag`, `operation=reconfigure`, an empty `parameters` object and a target exactly equal to the root-owned local target. Other services, operations, targets and replayed nonces are rejected.

The handler invokes only the existing fixed SWAG `status` probe. It checks the exact CT ID, SWAG component state and observation freshness (15 seconds maximum). It does not call the HIS installer, run a shell, modify the guest, enqueue a generic worker job or register a mutation handler. A successful response is `preflight_passed` with `effectState=not_started`; it is not an installation or reconfiguration success. Probe failures are `precondition_failed` with `effectState=not_started`. Cancellation is cooperative and also records `not_started`.

The generic V2 intake remains accepted-only. The generic V2 worker is not started. The ProxUI-side signed-manifest client and administrator UI are implemented behind disabled-by-default flags. End-to-end use still requires independent security review and the complete disposable-host matrix; do not expose the agent endpoint to browsers.

### Required negative and concurrency checks

On the disposable host, with both flags enabled only for the test window, record these results:

- [ ] The route returns 404 with `HIS_AGENT_V2_PREFLIGHT_ENABLED=0`.
- [ ] Agent startup fails closed if the preflight flag is 1 while V2 is 0.
- [ ] A valid signed `swag/reconfigure` request for the exact local target passes only when the live SWAG status is running and fresh.
- [ ] A stale observation, stopped/degraded SWAG, probe failure or wrong guest ID fails with `effectState=not_started`.
- [ ] Wrong signature, audience, service, operation or target is rejected.
- [ ] Replaying the same operation returns the persisted result without a second status probe; reusing a nonce with a new operation ID is rejected.
- [ ] Cancellation during the probe ends as cancelled with `effectState=not_started`.
- [ ] An unrelated queued V2 operation is not claimed or dispatched by the preflight route.
- [ ] No install, reconfigure, update, remove, shell, network or firewall effect occurs.
- [ ] The generic V2 worker remains stopped and the V1 capabilities response still advertises only `status`.

### Rollback

To close the route, set both flags to `0` and restart the agent:

```bash
sudo sed -i -e 's/^HIS_AGENT_V2_ENABLED=.*/HIS_AGENT_V2_ENABLED=0/' \
  -e 's/^HIS_AGENT_V2_PREFLIGHT_ENABLED=.*/HIS_AGENT_V2_PREFLIGHT_ENABLED=0/' \
  /etc/his-agent/agent.env
sudo systemctl restart his-agent.service
```

Verify the route returns 404, then remove the preflight target file if the test is abandoned. Preserve sanitized test evidence and the exact configuration used. Any failure, unexpected state change or ambiguous result is NO-GO. Production activation remains a separate human decision after the complete disposable-host matrix and independent security review.


## 12. ProxUI V2 signing key provisioning and rotation

This section applies only after the ProxUI-side V2 preflight client is merged and independently reviewed. The V2 signing private key belongs exclusively to the ProxUI backend. Never place it on the Proxmox agent, in the repository, in a browser bundle, in a CI artifact or in a support log.

### Initial key provisioning

Generate an Ed25519 key pair on a trusted administration workstation:

```bash
umask 077
openssl genpkey -algorithm ED25519 -out proxui-his-v2-private.pem
openssl pkey -in proxui-his-v2-private.pem -pubout -out proxui-his-v2.pub.pem
```

Choose a key ID matching `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. Install only the public key on the disposable Proxmox host:

```bash
sudo install -o root -g root -m 0644 proxui-his-v2.pub.pem \
  /etc/his-agent/keys/<KEY_ID>.pub.pem
sudo stat -c '%U:%G %a %F' /etc/his-agent/keys/<KEY_ID>.pub.pem
```

Mount the private key into the ProxUI backend as a secret file, owned by the backend runtime UID and mode 0600 (or stricter). Set:

- `HIS_AGENT_V2_PREFLIGHT_ENABLED=true`
- `HIS_AGENT_V2_AUDIENCE` to the exact `HIS_AGENT_INSTANCE_ID` configured on the agent
- `HIS_AGENT_V2_KEY_ID` to the installed public-key filename without `.pub.pem`
- `HIS_AGENT_V2_SIGNING_KEY_FILE` to the absolute mounted private-key path

The agent separately requires `HIS_AGENT_V2_ENABLED=1` and `HIS_AGENT_V2_PREFLIGHT_ENABLED=1`. The two sides must agree on audience and key ID. The backend validates ownership and private-key permissions before signing. Do not copy the private key to the Proxmox host.

### Rotation

1. Generate a new Ed25519 pair with a new key ID.
2. Install the new public key root-owned on the agent while retaining the old public key.
3. Mount the new private key in ProxUI and update `HIS_AGENT_V2_KEY_ID` and `HIS_AGENT_V2_SIGNING_KEY_FILE`.
4. Restart the backend and confirm one signed preflight succeeds on the disposable host.
5. Wait longer than the maximum signed-manifest lifetime (10 minutes) and verify there are no in-flight operations signed by the old key.
6. Remove the old public key and restart the agent. Confirm manifests signed with the old key are rejected.

Never overwrite a public-key file in place while requests are in flight. Use a new key ID for each rotation and preserve a protected copy of the old key until the rollback window has closed.

### Revocation and emergency closure

To revoke one mTLS client, remove its exact CN from the root-owned `HIS_ALLOWED_CLIENT_CN_FILE` (or the configured static allowlist) and verify the next request is rejected. To close V2 preflight completely, set both V2 flags to `0` on the agent and set `HIS_AGENT_V2_PREFLIGHT_ENABLED=false` on the backend, then restart both services. Keep the public-key directory intact for forensic review until the incident record is complete.

Record key IDs, public-key fingerprints, certificate serials/expiry, audience, configuration change approvals and revocation timestamps. Never record private-key bytes or include private-key material in the report.


## 13. Agent SQLite backup and restore

The agent stores bounded job and V2 operation state in the SQLite database configured by `HIS_AGENT_DB` (default `/var/lib/his-agent/jobs.sqlite3`). This database contains operation metadata and signed manifests, but never the ProxUI signing private key or TLS private keys. Treat backups as restricted operational data.

### Backup

For the simplest consistent offline backup, stop the agent first:

```bash
sudo systemctl stop his-agent.service
sudo install -d -o root -g root -m 0700 /root/his-agent-backups
sudo python3 - <<'PY'
import sqlite3
source = sqlite3.connect("file:/var/lib/his-agent/jobs.sqlite3?mode=ro", uri=True)
destination = sqlite3.connect("/root/his-agent-backups/jobs.sqlite3")
source.backup(destination)
destination.close()
source.close()
PY
sudo chown root:root /root/his-agent-backups/jobs.sqlite3
sudo chmod 0600 /root/his-agent-backups/jobs.sqlite3
sudo sha256sum /root/his-agent-backups/jobs.sqlite3
sudo systemctl start his-agent.service
```

Record the checksum and backup timestamp in the protected operations record. Do not copy the database into the repository or attach it to public CI artifacts.

### Restore

Restore only on the same disposable/pre-production environment first:

```bash
sudo systemctl stop his-agent.service
sudo cp -a /var/lib/his-agent/jobs.sqlite3 /root/his-agent-backups/jobs.sqlite3.before-restore
sudo sh -c 'for suffix in -wal -shm; do file="/var/lib/his-agent/jobs.sqlite3${suffix}"; if [ -e "$file" ]; then mv "$file" "/root/his-agent-backups/jobs.sqlite3.before-restore${suffix}"; fi; done'
sudo install -o root -g root -m 0600 /root/his-agent-backups/jobs.sqlite3 /var/lib/his-agent/jobs.sqlite3
sudo python3 - <<'PY'
import sqlite3
connection = sqlite3.connect("file:/var/lib/his-agent/jobs.sqlite3?mode=ro", uri=True)
result = connection.execute("PRAGMA integrity_check").fetchone()[0]
connection.close()
if result != "ok":
    raise SystemExit("SQLite integrity check failed")
PY
sudo systemctl start his-agent.service
sudo systemctl status --no-pager his-agent.service
```

Confirm that the service starts, the database remains root-owned mode 0600, and the expected job records can be queried. Preserve the pre-restore database until the exercise is signed off.

Recovery is deliberately fail-closed for V2 operations: an operation restored in `running` or `cancel_requested` state becomes `reconciliation_required` and is never automatically requeued. Do not manually edit status rows to force a retry. V1 status jobs are read-only and may be safely recovered by their existing job-store policy. After restore, verify that no lifecycle mutation worker has started and that both V2 preflight flags remain at the approved state (normally `0` outside the disposable test window).

## 14. Isolated agent load and failure tests

The agent CI runs the Python unit/integration suite without contacting a Proxmox host:

```bash
python3 -m unittest discover -s installer/agent/tests -v
```

The V2 SQLite operation store includes a bounded concurrency stress test with eight simultaneous contenders:

- Eight concurrent submissions of the exact same signed manifest produce exactly one new operation; the remaining submissions are idempotent reads of that same operation.
- Eight concurrent attempts to claim that operation produce exactly one running claim; all other claim attempts receive a transition conflict.
- Restart tests prove that `running` and `cancel_requested` V2 operations become `reconciliation_required` and are never automatically requeued.
- Additional isolated tests cover digest mismatch, nonce replay, expired manifests, cancellation receipts, ambiguous outcomes and the dedicated preflight route's target/replay/cancellation boundaries.

These checks validate deterministic store concurrency and fail-closed recovery. They are not a production load benchmark and do not replace the disposable-Proxmox pre-production matrix in Sections 10–13. Preserve CI run IDs and job conclusions with the release evidence.


## 10. ProxUI attestation gate before key activation

The V1.0 pre-production attestation API records the disposable run as evidence. It does not execute the checks or certify the uploaded bundle automatically. An administrator must inspect the evidence bundle and approve its exact digest.

The submitted run must include the exact pending adapter key SHA-256 fingerprint and contain exactly these 16 checks, each with a SHA-256 evidence digest:

- `mtls-client-auth`
- `uri-san-binding`
- `exact-target-binding`
- `signed-request-validation`
- `request-expiry`
- `request-replay-rejection`
- `signed-receipt-validation`
- `receipt-expiry`
- `receipt-replay-rejection`
- `postcondition-validation`
- `persistent-queue-restart`
- `worker-quota-limits`
- `audit-log`
- `key-rotation`
- `revocation-deny-first`
- `emergency-stop`

A run can be submitted with failed checks for review, but it cannot be approved unless every required check is marked passed. Approval is bound to the exact adapter instance, Proxmox server, guest type/ID, agent/protocol version and evidence-bundle digest; it expires after 30 days.

Admin API:
- `POST /api/his/preprod-attestations` submits a disposable run.
- `POST /api/his/preprod-attestations/:runId/approve` requires `APPROVE <attestationDigest>`.
- `POST /api/his/preprod-attestations/:runId/reject` requires `REJECT <attestationDigest>` and permanently records a failed review.
- `POST /api/his/preprod-attestations/:runId/revoke` requires `REVOKE <attestationDigest>`.

Key activation and signed-request verification are blocked unless an approved, unexpired attestation exists for the exact adapter target. Revoking an attestation also revokes all pending/active trust keys for that instance. This revokes ProxUI trust; it does not stop the remote systemd process or change the host firewall.


## 10. Signed pre-production evidence required by ProxUI

The ProxUI approval gate does not accept a browser-generated checklist or an administrator's unsigned assertion as evidence. Configure a separate Ed25519 public-key allowlist in the ProxUI backend:

```dotenv
HIS_PREPROD_RUNNER_TRUST_KEYS_JSON={"disposable-runner-2026":"-----BEGIN PUBLIC KEY-----..."}
```

The corresponding private key must remain in a protected CI/pre-production runner environment, separate from the disposable Proxmox host and from the HIS adapter key being tested. Never copy the runner private key into the ProxUI container, Proxmox host, evidence bundle, or Git repository. Keep the public key in the backend configuration only. An empty allowlist rejects every pre-production attestation.

The trusted runner must execute the complete 16-check matrix in this document and produce one SHA-256 digest per check. Each digest must identify the exact immutable evidence artifact for that check. The signed manifest binds:

- owner and ProxUI adapter instance;
- unique run UUID and exact Proxmox server/guest identity;
- HIS agent version, protocol version and Proxmox VE version;
- all 16 fixed check IDs, outcomes and evidence SHA-256 digests;
- the tested adapter public-key fingerprint and agent bundle SHA-256;
- the trusted runner key ID.

The backend computes the canonical attestation digest from those fields. The runner signs the 32 digest bytes with Ed25519 and submits the 64-byte signature as unpadded base64url in `runnerSignature`. The API accepts only a runner key ID present in `HIS_PREPROD_RUNNER_TRUST_KEYS_JSON`, a canonical base64url signature, and a valid signature over the exact digest. Changing any target, check result, artifact digest, agent version, key fingerprint or runner identity invalidates the signature.

The canonical digest object uses this property order: `ownerId`, `instanceId`, `runId`, `target` (with `serverId`, `guestType`, `guestId`, `instanceId`), `agentVersion`, `protocolVersion`, `proxmoxVersion`, `checks` (sorted by `id`, each with `id`, `status`, `evidenceDigest`), `keyFingerprint`, `bundleDigest`, `runnerKeyId`. Serialize this object as UTF-8 JSON without whitespace, calculate SHA-256, then sign the raw 32 digest bytes. The signature itself is not part of the digest.

An administrator must still review and approve the exact attestation digest using the `APPROVE <digest>` confirmation. Approval expires after 30 days and is bound to the exact pending adapter key fingerprint and Proxmox target. Activation and every subsequent trust lookup re-check the approved, unexpired attestation. Revoking the attestation revokes pending and active keys for that adapter instance.

This signature establishes provenance from the configured runner; it does not replace review of the underlying evidence artifacts. Preserve the artifacts, their SHA-256 values, runner logs and environment versions for independent review. If the runner key is compromised, remove it from the allowlist and revoke affected adapter trust immediately. The current agent remains status/inspect/plan-only: this gate does not enable apply, rollback or arbitrary shell execution.


## 8. HIS V2 operation queue retention

The active admission limit counts only live `accepted`, `queued`, `running` and `cancel_requested` operations. Expired `accepted`/`queued` work is transitioned to `expired` before admission is evaluated; terminal expired records follow the configured terminal retention cleanup. `reconciliation_required` records are **retained indefinitely until an operator resolves them** and are excluded from active queue capacity, so an ambiguous operation remains auditable without permanently starving new work. They must never be auto-replayed or automatically deleted.


## 14. Dry-run configuration check and installation rollback

Before any start, validate the configuration without opening a port, generating a certificate or enabling a unit:

```bash
sudo bash -c 'set -a; . /etc/his-agent/agent.env; exec python3 /opt/his/agent/server.py --check-config'
```

`configuration_ok` only means the files, permissions and variables are coherent. It is not a GO.

Preconditions for enabling the agent: disposable host identified, `--check-config` successful, firewall rule prepared, rollback owner named, independent security review and written human GO.

Rollback of the installation itself (disposable host only):

```bash
sudo systemctl disable --now his-agent.service
sudo rm /etc/systemd/system/his-agent.service
sudo systemctl daemon-reload
sudo rm -r /opt/his/agent
```

`/etc/his-agent` and `/var/lib/his-agent` are kept: they hold keys and evidence that a human removes deliberately.
