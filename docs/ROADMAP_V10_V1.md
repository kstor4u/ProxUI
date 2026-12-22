# ProxUI V0.10 → V1.0 release gates

This document defines the remaining integration and release work after the V0.9 catalogue, declarative template and deployment-preview foundations. It is a gate list, not a claim that the items are already complete.

## V0.10 — close the operator workflow

### Deployment planning
- [x] Build previews from server-side Proxmox inventory only; never trust client-supplied capacity, guest inventory, bridge or storage facts.
- [x] Persist a normalized inventory snapshot and bind inventory, template, catalog/dependency, policy, parameter and exact-target digests into the plan.
- [x] Revalidate immediately before approval; use owner-scoped compare-and-set on plan digest, state and expiry.
- [x] Record approver, approval time and approved digest; require the exact digest confirmation phrase (the phrase itself is not persisted).
- [x] Keep blocked/unknown previews non-approvable; never convert unknown evidence into a pass.
- [ ] Add a dependency graph visualization; deterministic dependency resolution and typed parameter/secret-reference validation are implemented.
- [ ] Expand batch planning to multiple servers and stop-on-error semantics; the read-only batch UI/API currently handles up to 10 guest targets across nodes on one server with concurrency 2.

### Adapter and agent boundary
- [ ] Define a signed, versioned, target-bound adapter envelope and strict capability negotiation.
- [ ] Bind every request and receipt to server ID, guest type, guest ID, adapter ID/version, plan digest and a unique nonce.
- [ ] Add anti-replay, key rotation, revocation, bounded payloads, deadlines and output limits.
- [ ] Implement HIS status/inspect/plan-only comparison and simulation; no apply/rollback capability is accepted by the current contract.
- [ ] Require signed receipts and independently verified postconditions before any future state transition.
- [ ] Keep the mutating worker disabled by default and absent from the normal deployment path.

### Operator experience
- [ ] Complete the wizard's resource/network/storage editing and final review; application/version, Proxmox target, typed parameters and opaque secret references are implemented.
- [x] Show current-vs-desired architecture, CPU, memory, disk, network, guest-ID and backup-policy state alongside compatibility evidence, blockers, unknowns, effects and rollback plan.
- [x] Add append-only timeline events for preview creation, invalidation, expiry and approval; review/reconciliation events remain.
- [x] Add JSON/Markdown export links and audited approval decisions; broaden audit references to all plan transitions.
- [ ] Add accessible empty/loading/error states and mobile layouts.

## V1.0 — production readiness

### Security
- [ ] Independent security review of authentication, session/CSRF/Origin controls, role boundaries and owner isolation.
- [ ] Verify all secret-bearing fields are encrypted at rest, never logged, never exported and never returned by APIs.
- [x] Document key generation, backup and emergency revocation; add versioned AES-256-GCM key IDs and an offline compare-and-set rotation command for Proxmox credentials and application secrets.
- [ ] Verify Proxmox URL/IP/CIDR restrictions, TLS validation, mTLS client identity and certificate revocation.
- [ ] Verify there is no remote shell, arbitrary command, arbitrary path or unbounded URL execution surface.
- [ ] Keep remote mutating execution disabled until disposable preproduction, independent review and explicit human GO are recorded.

### Reliability and operations
- [ ] Validate clean install, upgrade from the previous supported version and rollback on a disposable environment.
- [ ] Verify MongoDB indexes, startup migrations, readiness/liveness behavior and recovery after database interruption.
- [ ] Exercise backup creation, restore, integrity verification and documented recovery objectives.
- [ ] Validate bounded concurrency, timeouts, retries, idempotency and behavior during partial Proxmox/agent outages.
- [x] Publish the V1 production runbook for install, upgrade, backup/restore, credential handling, incident response and rollback; automated encryption-key rotation is available as an offline command and requires a maintenance window plus a verified backup.

### Release engineering
- [ ] All CI jobs green on the exact release commit: frontend, backend, host-agent, HIS-agent, dependency audit and container/Compose validation.
- [ ] Add end-to-end coverage for login, owner isolation, catalog trust, preview creation, stale invalidation, approval CAS and exports.
- [ ] Run dependency, container and secret-scanning audits; resolve or explicitly document accepted findings.
- [ ] Protect and sign the Git release tag; the tag-triggered release workflow now builds multi-arch GHCR images, signs immutable image digests with keyless cosign, and publishes a source SBOM plus checksums.
- [ ] Publish changelog, supported versions, configuration reference and known limitations.
- [ ] Perform a release-candidate installation and smoke test before publishing V1.0.

## Non-negotiable release invariants

1. A preview is not an approval.
2. An approval is not an execution.
3. A successful adapter response is not proof of completion; postconditions and receipts must be verified.
4. Unknown inventory or policy evidence blocks approval.
5. Every read and mutation is owner-scoped, role-checked and audited where applicable.
6. Secret plaintext never appears in plans, logs, audit records, exports or browser responses.
7. No remote mutating deployment is enabled by default.
