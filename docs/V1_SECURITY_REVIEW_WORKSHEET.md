# V1.0 independent security review worksheet

**Purpose:** provide a repeatable evidence pack for an independent reviewer before a V1.0 production approval. This worksheet is not itself an independent review, certification, or approval. Keep every gate open until a reviewer who did not implement the controls records evidence and signs the result.

## Review record

- Product commit: `[exact 40-character commit]`
- Release candidate/tag: `[tag or none]`
- Review date and environment: `[UTC date, disposable environment]`
- Reviewer and organization: `[independent reviewer]`
- Scope exclusions and rationale: `[list]`
- Evidence bundle location and SHA-256: `[immutable location and digest]`

## Required review matrix

| Area | Required examination | Evidence to retain | Result |
|---|---|---|---|
| Authentication | Bootstrap race, password verification, session creation/expiry/revocation, database failure behavior | Test run, route traces, relevant configuration | Not reviewed |
| Session and CSRF | Cookie flags, production Secure behavior, exact Origin, custom header, Fetch Metadata, CORS preflight, no-store on success and errors | Browser/API traces with secrets redacted | Not reviewed |
| Authorization | Every HTTP route and Socket.IO event; admin-only mutations; role changes and stale sessions | Route-to-middleware matrix and negative tests | Not reviewed |
| Ownership | Every server/task/secret/catalog/plan/draft/receipt query is owner-scoped; cross-owner reads and writes fail closed | Query audit, two-owner integration evidence | Not reviewed |
| Secret handling | Encryption at rest, key separation, projections, DTOs, logs, errors, audit, exports, backups and browser responses | Storage samples, API captures, log scan, restore inspection | Not reviewed |
| Proxmox destination and TLS | HTTPS, literal IPv4, port 8006, CIDR allowlist, redirect rejection, certificate chain and IP SAN validation | Exact release configuration and disposable Proxmox TLS test report | Not reviewed |
| HIS agent boundary | mTLS identity/CN/URI SAN, revocation, fixed operation/service allowlists, wrapper paths, argument arrays, `shell=False`, bounded output/timeouts, no arbitrary path/command | Source review, protocol tests, negative request corpus | Not reviewed |
| Adapter and deployment boundary | Signed target-bound envelopes, nonce/replay checks, receipt verification, unknown-state handling, worker disabled by default | Protocol test report and runtime configuration | Not reviewed |
| Data lifecycle | Migration checksums, backup encryption/access, restore integrity, owner erasure and session invalidation | Migration and restore-drill logs | Not reviewed |
| Runtime isolation | Container user/capabilities, mounts, network egress, MongoDB exposure, host-agent D-Bus/Polkit rights | Effective Compose/runtime inspection and host policy | Not reviewed |
| Supply chain | Dependency audit, image scans, SBOM, immutable digests, signatures, exact-commit CI gate | CI URLs, SBOMs, digests, signature verification | Not reviewed |

## Mandatory negative tests

- Anonymous and non-admin callers cannot reach privileged endpoints or events.
- A database outage never authenticates a caller or grants a role.
- A user cannot read, mutate, export, or infer another owner's records.
- Secret plaintext, ciphertext metadata, password hashes, private keys, session identifiers and tokens are absent from API DTOs, logs, audit records and exports.
- Proxmox redirects, non-allowlisted addresses, invalid certificates and mismatched IP SANs are rejected.
- HIS agent rejects unknown operations, service identifiers, guest IDs, paths, command arguments, expired requests, duplicate nonces, revoked identities and oversized payloads.
- No remotely supplied value reaches a shell, command string, filesystem path or unrestricted URL.
- Interrupted mutating lifecycle operations remain ambiguous/reconciliation-required; they are never automatically replayed.
- The mutating worker remains unavailable in the normal deployment configuration.

## Evidence handling and sign-off

Do not attach production secrets, private keys, raw session cookies, unredacted logs, or customer data. Record exact commit IDs and tool versions. Preserve failed as well as successful evidence. Any finding must include severity, affected component, reproduction, impact, remediation owner, and retest result.

| Sign-off | Name | Date | Evidence reference |
|---|---|---|---|
| Independent security reviewer | Pending | Pending | Pending |
| Operations / recovery reviewer | Pending | Pending | Pending |
| Release owner | Pending | Pending | Pending |

A V1.0 release must not be marked production-ready while a mandatory review row is pending or failed. Remote mutating deployment remains disabled until disposable preproduction validation, independent review, and explicit human GO are all recorded.
