# V1.0 release-candidate evidence runbook

This runbook turns the remaining V1.0 operational gates into a reproducible evidence record. It is intentionally a procedure and blank record, not a claim that the tests have been run. Execute it against an isolated disposable environment using the exact candidate commit and retain the output in a protected, immutable evidence bundle.

## 1. Candidate identity and freeze

Freeze the candidate commit first, then complete this evidence record in a subsequent commit on `main`. The record must name the frozen candidate's full SHA; do not try to write a commit's own SHA into that same commit (that would be self-referential). The release workflow reads the approved record from the current `main` branch and checks that its SHA exactly matches the tagged candidate. Keep the candidate tag on the frozen code commit, not on the later evidence-record commit.

Record before testing:

- Candidate commit SHA (40 hex): 
- Candidate image references and immutable digests:
- Source SBOM SHA-256:
- Checksums manifest SHA-256:
- Cosign verification output and identity:
- CI workflow run URL and all job conclusions:
- Proxmox VE exact version/build:
- Debian, kernel, systemd, Docker/Compose and MongoDB versions:
- Test environment identifier and UTC window:
- Operator and independent witness:

Reject the candidate if any image was rebuilt from a different source commit, any artifact digest differs from the signed manifest, or a required CI job is pending/failed. Run the release verifier against the exact candidate commit and retain its complete output.

## 2. Clean installation

Use a fresh disposable host/VM with no existing ProxUI volumes or secrets.

- [ ] Verify documented prerequisites and supported OS/runtime versions.
- [ ] Generate fresh application encryption/session secrets outside the repository.
- [ ] Install from the exact candidate release artifacts, not a developer working tree.
- [ ] Confirm services start in the documented order and readiness only becomes healthy after migrations and database checks pass.
- [ ] Confirm default deployment has no host Docker socket, no privileged application container, no public MongoDB listener, and no HIS agent overlay unless explicitly selected.
- [ ] Confirm HIS agent and all V2/mutation flags remain disabled.
- [ ] Complete bootstrap and login; verify Secure/HttpOnly/SameSite cookie behavior in the production-like HTTPS topology.
- [ ] Record container users, capabilities, mounts, published ports and effective networks.
- [ ] Capture sanitized logs and health/readiness responses.

Evidence: command transcript, effective Compose configuration with secrets redacted, image digests, screenshots/API traces, migration ledger and service health output.

## 3. Upgrade from previous supported release

Restore a representative sanitized fixture created by the previous supported release.

- [ ] Record source release, schema version and fixture checksum.
- [ ] Take and checksum a pre-upgrade backup; verify it is readable.
- [ ] Upgrade using the documented procedure and exact candidate images.
- [ ] Confirm every migration is applied once, with expected checksum and completion record.
- [ ] Restart all services and verify migration idempotency.
- [ ] Verify login, owner isolation, Proxmox connection DTOs, inventory, plans, audit history and exports.
- [ ] Verify no secret plaintext or encrypted secret metadata appears in API responses or logs.
- [ ] Preserve migration output, before/after schema evidence and sanitized functional test results.

## 4. Rollback and recovery

Do not assume application-image rollback is safe after a schema migration.

- [ ] Follow the documented backup-first rollback procedure.
- [ ] Restore the pre-upgrade database and persistent data into an isolated recovery instance.
- [ ] Verify database integrity, owner-scoped records, authentication and encrypted credential readability using the original protected key material.
- [ ] Confirm no sessions from the failed candidate remain valid.
- [ ] Confirm V2 operation states interrupted during recovery become reconciliation-required and are never automatically requeued.
- [ ] Measure recovery time and data-loss window; compare with the operator-approved RTO/RPO.
- [ ] Record any manual recovery steps and obtain operations sign-off.

If rollback requires an undocumented schema downgrade or secret/key reconstruction, mark NO-GO and preserve the failed environment for analysis.

## 5. Backup and off-host restore drill

- [ ] Configure scheduled backups to a separate failure domain, not only a Docker volume or the same Proxmox storage pool.
- [ ] Verify encryption in transit and at rest, least-privilege write/read credentials, retention and deletion policy.
- [ ] Verify backup completion alerts and stale-backup alerts.
- [ ] Select a backup without modifying the source environment; record timestamp and SHA-256.
- [ ] Restore into a clean isolated target using the documented recovery key process.
- [ ] Run database integrity checks and application startup/migration checks.
- [ ] Verify representative user-owned data, audit history and encrypted secrets are intact.
- [ ] Verify account erasure and session invalidation semantics remain correct after restore.
- [ ] Measure actual RPO/RTO and compare with approved targets.

A backup stored only on the source host, same storage pool or same administrative credentials does not satisfy the off-host gate.

## 6. Proxmox TLS and compatibility certification

For every supported Proxmox VE build in the release matrix:

- [ ] Issue a server certificate from the intended CA with the exact node IPv4 as an IP SAN.
- [ ] Verify a valid chain and correct IP SAN are accepted by the exact production client configuration.
- [ ] Verify expired, not-yet-valid, untrusted, wrong-CA and mismatched-IP-SAN certificates are rejected.
- [ ] Verify redirects are rejected and no credentials are forwarded to a redirected destination.
- [ ] Verify only explicitly allowlisted IPv4 destinations on TCP/8006 are accepted.
- [ ] Verify API token permissions match the documented least-privilege role.
- [ ] Record Proxmox VE build, OpenSSL/runtime versions, certificate fingerprints and sanitized handshake traces.

Before the matrix, run the read-only chain/IP-SAN probe from the disposable preproduction network using the same CA bundle intended for ProxUI:

```bash
bash scripts/check-proxmox-tls-preprod.sh <NODE_IPV4> <TRUSTED_CA_FILE> 8006
```

The probe requires an IPv4 literal, verifies the certificate chain against the supplied CA and enforces the exact IP SAN. It has a 15-second timeout and fails closed. It does not replace the full negative-certificate matrix or a test through the exact ProxUI API client.

Do not disable certificate verification or add broad CIDR ranges to make a failed test pass.

## 7. Proxmox mutation idempotency

Use a disposable Proxmox cluster and the exact candidate commit. Follow `docs/PROXMOX_MUTATION_IDEMPOTENCY_CONTRACT.md`; receipt-only duplicate responses are allowed, but do not enable automatic retries or a second upstream dispatch.

- [ ] Verify every supported mutation route requires a valid `Idempotency-Key` before any upstream mutation.
- [ ] Submit concurrent identical requests with the same owner/server/route/key and prove exactly one upstream dispatch occurs.
- [ ] Replay a succeeded request with the same key and digest; verify the stored receipt is returned and no second Proxmox call occurs.
- [ ] Reuse a key with changed target or parameters; verify HTTP 409 and zero upstream calls.
- [ ] Interrupt the process before dispatch, after dispatch begins, after Proxmox acceptance and before receipt persistence; prove every ambiguous state fails closed and is never automatically re-dispatched.
- [ ] Simulate database unavailability and unique-index races; prove no mutation is sent without a durable reservation and no duplicate dispatch wins a race.
- [ ] Verify transport timeout and upstream 5xx become `unknown`, with stable operation ID, and remain blocked pending reconciliation.
- [ ] Verify owner/server isolation for receipt lookup, no raw key or secret in MongoDB/API/logs, and account deletion removes the owner's receipts.
- [ ] Verify the admin-only unknown-receipt queue is owner/server-scoped, bounded to 100 records, and returns no-store responses.
- [ ] Attach one HTTPS evidence reference and SHA-256 digest to an unknown receipt; verify reviewer/time are recorded, a second decision is rejected, and the receipt remains `unknown` with no redispatch permission.
- [ ] Verify receipts have no TTL and remain until owner deletion; confirm owner deletion purges them.
- [ ] Restore a database snapshot older than the latest mutation; verify all mutation routes remain disabled until ledger continuity is proven or every ambiguous operation is reconciled.
- [ ] Before restore, set `PROXMOX_MUTATIONS_DISABLED=true` in `backend/.env` and recreate the backend container with `docker compose -f deployment/docker-compose.yml up -d --force-recreate backend`; verify guest mutation routes return HTTP 423 while read-only GET routes remain available.
- [ ] Keep the lock enabled through receipt/task reconciliation. Only set `PROXMOX_MUTATIONS_DISABLED=false` and recreate the backend container after the operator signs off on ledger continuity.
- [ ] Independently review all mutation entry points and the MongoDB replica-set concurrency/crash test evidence.

Evidence: exact request/response traces with credentials redacted, Proxmox task inventory before/after, MongoDB ledger records, replica-set test logs, crash-injection matrix, and reviewer sign-off.

## 8. HIS agent boundary

Follow `installer/docs/HIS_AGENT_PREPROD_VALIDATION.md` in full on a disposable Proxmox installation. Attach the exact 16-check signed runner evidence bundle required by the ProxUI attestation gate, plus the 13 fixed-probe matrix and systemd sandbox review. The agent remains disabled by default; a passing status/preflight test is not permission to enable mutation.

## 9. Security review

An independent reviewer who did not implement the controls must complete `docs/V1_SECURITY_REVIEW_WORKSHEET.md` against this exact candidate commit. Attach findings, reproductions, severity, remediation and retest evidence. An unsigned internal checklist is not independent approval.

## 10. Final release decision

All of the following must be true:

- [ ] Exact candidate CI is fully green.
- [ ] Source/image SBOMs, checksums, image digests and signatures verify.
- [ ] Independent security review is signed with no unresolved release-blocking finding.
- [ ] Proxmox TLS/compatibility matrix is complete for the declared support range.
- [ ] Proxmox mutation idempotency and crash-boundary certification is complete.
- [ ] Clean install, previous-version upgrade and rollback are complete.
- [ ] Off-host backup and isolated restore drill meet approved RPO/RTO.
- [ ] HIS agent and remote mutating execution remain disabled unless separately approved by explicit human GO.
- [ ] Release owner signs the exact commit, tag, image digests and evidence bundle digest.

## 11. Evidence index

Package the sanitized evidence artifacts into the approved restricted bundle, compute its SHA-256 after the bundle is finalized, and record both its immutable location and digest in `V1_RELEASE_CANDIDATE_EVIDENCE.md`. The release gate rejects a missing or malformed digest, and the published release includes the approved record in its signed checksum manifest.

| Gate | Artifact path/URL | SHA-256 | Operator | Reviewer | Result |
|---|---|---|---|---|---|
| Exact-commit CI | Pending | Pending | Pending | Pending | Pending |
| Clean install | Pending | Pending | Pending | Pending | Pending |
| Upgrade | Pending | Pending | Pending | Pending | Pending |
| Rollback | Pending | Pending | Pending | Pending | Pending |
| Off-host backup/restore | Pending | Pending | Pending | Pending | Pending |
| Proxmox TLS matrix | Pending | Pending | Pending | Pending | Pending |
| Proxmox mutation idempotency | Pending | Pending | Pending | Pending | Pending |
| HIS pre-production | Pending | Pending | Pending | Pending | Pending |
| Independent security review | Pending | Pending | Pending | Pending | Pending |
| Final release approval | Pending | Pending | Pending | Pending | Pending |

A pending or failed mandatory row is a NO-GO. Do not create or publish the V1.0 tag until every mandatory gate is complete and signed.
