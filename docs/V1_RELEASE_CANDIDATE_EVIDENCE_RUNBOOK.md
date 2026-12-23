# V1.0 release-candidate evidence runbook

This runbook turns the remaining V1.0 operational gates into a reproducible evidence record. It is intentionally a procedure and blank record, not a claim that the tests have been run. Execute it against an isolated disposable environment using the exact candidate commit and retain the output in a protected, immutable evidence bundle.

## 1. Candidate identity and freeze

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

Do not disable certificate verification or add broad CIDR ranges to make a failed test pass.

## 7. HIS agent boundary

Follow `installer/docs/HIS_AGENT_PREPROD_VALIDATION.md` in full on a disposable Proxmox installation. Attach the exact 16-check signed runner evidence bundle required by the ProxUI attestation gate, plus the 13 fixed-probe matrix and systemd sandbox review. The agent remains disabled by default; a passing status/preflight test is not permission to enable mutation.

## 8. Security review

An independent reviewer who did not implement the controls must complete `docs/V1_SECURITY_REVIEW_WORKSHEET.md` against this exact candidate commit. Attach findings, reproductions, severity, remediation and retest evidence. An unsigned internal checklist is not independent approval.

## 9. Final release decision

All of the following must be true:

- [ ] Exact candidate CI is fully green.
- [ ] Source/image SBOMs, checksums, image digests and signatures verify.
- [ ] Independent security review is signed with no unresolved release-blocking finding.
- [ ] Proxmox TLS/compatibility matrix is complete for the declared support range.
- [ ] Clean install, previous-version upgrade and rollback are complete.
- [ ] Off-host backup and isolated restore drill meet approved RPO/RTO.
- [ ] HIS agent and remote mutating execution remain disabled unless separately approved by explicit human GO.
- [ ] Release owner signs the exact commit, tag, image digests and evidence bundle digest.

## 10. Evidence index

| Gate | Artifact path/URL | SHA-256 | Operator | Reviewer | Result |
|---|---|---|---|---|---|
| Exact-commit CI | Pending | Pending | Pending | Pending | Pending |
| Clean install | Pending | Pending | Pending | Pending | Pending |
| Upgrade | Pending | Pending | Pending | Pending | Pending |
| Rollback | Pending | Pending | Pending | Pending | Pending |
| Off-host backup/restore | Pending | Pending | Pending | Pending | Pending |
| Proxmox TLS matrix | Pending | Pending | Pending | Pending | Pending |
| HIS pre-production | Pending | Pending | Pending | Pending | Pending |
| Independent security review | Pending | Pending | Pending | Pending | Pending |
| Final release approval | Pending | Pending | Pending | Pending | Pending |

A pending or failed mandatory row is a NO-GO. Do not create or publish the V1.0 tag until every mandatory gate is complete and signed.
