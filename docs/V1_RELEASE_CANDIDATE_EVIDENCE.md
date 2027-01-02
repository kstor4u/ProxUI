# ProxUI V1.0 release-candidate evidence

Complete and approve this record on `main` **after** the candidate code commit is frozen. Set `Full Git commit SHA` to that exact candidate SHA. The release workflow reads this record from `main` and rejects a mismatch, any unchecked evidence item, or the absence of an explicit `APPROVED FOR RELEASE` decision. Do not tag the evidence-record commit as the candidate; tag the frozen code commit.

This record is completed for one exact release-candidate commit. It is not a self-approval: evidence must be attached by the operator/reviewer who performed each activity. A blank, unknown or failed item blocks production release approval.

## Candidate identity

- Candidate version:
- Full Git commit SHA:
- Source repository:
- Candidate date (UTC):
- Release owner:
- Previous supported version:
- Proposed deployment environment identifier (non-secret):

## CI and artifact integrity

- [ ] Required CI jobs passed on the exact candidate SHA (attach run URL and job summary).
- [ ] Dependency audit reviewed; unresolved findings and accepted exceptions recorded.
- [ ] Secret scan passed; no credentials or private keys are present in tracked source or artifacts.
- [ ] Container scan reviewed; all HIGH/CRITICAL findings with available fixes are resolved.
- [ ] Backend and frontend image digests recorded:
- [ ] Source SBOM and image SBOM/provenance references recorded:
- [ ] Release checksums and Cosign verification output attached.
- [ ] Signed tag resolves to the exact candidate SHA.

## Independent security review

Reviewer identity and organization:
Review date:
Review scope / commit range:
Report reference (store the report in the approved restricted location; do not paste secrets here):

- [ ] Authentication, session lifecycle, cookie attributes and Origin/CSRF controls reviewed.
- [ ] Admin/user role boundaries and owner-scoped access reviewed, including cross-owner negative tests.
- [ ] Secret creation, update, rotation, revocation and API non-disclosure reviewed.
- [ ] Proxmox URL parsing, address allowlists, TLS chain and IP-SAN verification reviewed.
- [ ] HIS mTLS identity, URI SAN, signed envelopes, nonce/replay protection and key revocation reviewed.
- [ ] No remote shell, arbitrary command, arbitrary path or unbounded URL execution path identified.
- [ ] Findings classified, assigned and either fixed or explicitly accepted by the release owner.

Write "None" if there are no findings; otherwise summarize severity, remediation owner, disposition and retest evidence.
Findings summary and disposition:

## Disposable Proxmox preproduction

Environment:
- Proxmox VE exact version/build:
- Node versions:
- Guest types and IDs used:
- TLS certificate issuer / SAN profile:
- Proxmox CA fingerprint (never include private keys):
- Validation date and operator:

- [ ] Certificate chain validation tested with the exact release configuration.
- [ ] IP-SAN behavior tested against the exact configured Proxmox endpoint.
- [ ] Allowed and denied CIDR cases verified.
- [ ] Read-only inventory and task flows verified.
- [ ] Agent mTLS identity and hot-revocation behavior verified.
- [ ] HIS preproduction controls executed and all evidence signatures verified.
- [ ] No production credentials, data or certificates were used.
- [ ] Remote mutating execution remained disabled throughout the exercise.

Attach logs with secrets and personal data redacted:

## Installation, upgrade, backup and recovery

Disposable environment identifier:
Operator:
Date:

- [ ] Clean installation completed from the candidate artifacts.
- [ ] Configuration validation completed; required secrets were generated out-of-band.
- [ ] Upgrade from the previous supported version completed.
- [ ] MongoDB migration checksums and restart idempotency verified.
- [ ] Logical backup copied to an off-host location.
- [ ] Restore drill completed from the off-host backup.
- [ ] Application-level integrity checks passed after restore.
- [ ] Rollback to the previous supported version completed and verified.
- [ ] Recovery time and recovery point observations recorded against agreed objectives.

Record measured durations and evidence references:

## Operational acceptance

- [ ] Monitoring, readiness/liveness and alert routing verified.
- [ ] Firewall and ingress/egress rules reviewed against the deployment baseline.
- [ ] Credential/certificate revocation and emergency stop runbooks reviewed.
- [ ] Backup schedule, off-host retention and restore owner assigned.
- [ ] Known limitations and unsupported Proxmox builds communicated to operators.
- [ ] Change window, rollback owner and incident contact confirmed.

## Final decision

- [ ] **REJECTED** — candidate must not be deployed.
- [ ] **CONDITIONAL** — listed conditions must be closed before deployment.
- [ ] **APPROVED FOR RELEASE** — release artifacts may be published.
- [ ] **APPROVED FOR PRODUCTION CHANGE** — separate production change approval recorded.

Decision owner:
Decision timestamp (UTC):
Write "None" if there are no outstanding conditions or accepted risks.
Conditions / accepted risks:
Evidence bundle location:
Evidence bundle SHA-256:

### Explicit execution boundary

Approval of this release record does not enable remote mutating application or HIS deployment. Such execution remains disabled until its separate disposable-preproduction gate, independent security review, target-specific approval and explicit human GO are completed and recorded. A release approval, CI result or signed artifact must never be treated as that GO.
