# ProxUI V0.10 → V1.0 release gates

This document defines the remaining integration and release work after the V0.9 catalogue, declarative template and deployment-preview foundations. It is a gate list, not a claim that the items are already complete.

## V0.10 — close the operator workflow

### Deployment planning
- [ ] Build previews from server-side Proxmox inventory only; never trust client-supplied capacity, guest inventory, bridge or storage facts.
- [ ] Persist a single normalized inventory snapshot and bind its digest, template digest, catalog digest, policy digest and exact target into the plan.
- [ ] Revalidate immediately before approval; use compare-and-set on owner, plan digest, state and expiry.
- [ ] Record who approved, when, the exact effects reviewed and the confirmation phrase.
- [ ] Keep blocked/unknown previews non-approvable; never convert unknown evidence into a pass.
- [ ] Add deterministic dependency graph visualization and parameter validation to the deployment wizard.
- [ ] Add multi-target planning only after single-target preview/approval is stable; bound concurrency and stop-on-error semantics.

### Adapter and agent boundary
- [ ] Define a signed, versioned, target-bound adapter envelope and strict capability negotiation.
- [ ] Bind every request and receipt to server ID, guest type, guest ID, adapter ID/version, plan digest and a unique nonce.
- [ ] Add anti-replay, key rotation, revocation, bounded payloads, deadlines and output limits.
- [ ] Implement HIS status/inspect/plan-only comparison and simulation; no apply/rollback capability is accepted by the current contract.
- [ ] Require signed receipts and independently verified postconditions before any future state transition.
- [ ] Keep the mutating worker disabled by default and absent from the normal deployment path.

### Operator experience
- [ ] Complete the wizard: application/version, target, resource profile, network, storage, parameters, secret references and final review.
- [ ] Show current vs desired state, compatibility evidence, blockers, unknowns, effects and rollback plan.
- [ ] Add timeline events for preview, invalidation, review, approval and reconciliation.
- [ ] Add export links and immutable audit references to every plan.
- [ ] Add accessible empty/loading/error states and mobile layouts.

## V1.0 — production readiness

### Security
- [ ] Independent security review of authentication, session/CSRF/Origin controls, role boundaries and owner isolation.
- [x] Encrypt Proxmox credentials and application secrets at rest with AES-256-GCM; keep ciphertext fields excluded from normal reads and exports. Continue release-level verification that no secret plaintext reaches logs or API responses.
- [x] Document key generation, offline compare-and-set rotation, protected recovery copies and emergency credential/certificate revocation.
- [ ] Verify Proxmox URL/IP/CIDR restrictions, TLS validation, mTLS client identity and certificate revocation.
- [ ] Verify there is no remote shell, arbitrary command, arbitrary path or unbounded URL execution surface.
- [ ] Keep remote mutating execution disabled until disposable preproduction, independent review and explicit human GO are recorded.

### Reliability and operations
- [ ] Validate clean install, upgrade from the previous supported version and rollback on a disposable environment.
- [ ] Verify MongoDB indexes, startup migrations, readiness/liveness behavior and recovery after database interruption.
- [ ] Exercise backup creation, restore, integrity verification and documented recovery objectives.
- [ ] Validate bounded concurrency, timeouts, retries, idempotency and behavior during partial Proxmox/agent outages.
- [x] Publish operator runbooks for install, upgrade, backup/restore, credential rotation, incident response and rollback.

### Release engineering
- [x] Add an exact-commit CI gate to the tag release workflow; green status is still required on the release commit before publishing.
- [ ] Add end-to-end coverage for login, owner isolation, catalog trust, preview creation, stale invalidation, approval CAS and exports.
- [ ] Run dependency, container and secret-scanning audits; resolve or explicitly document accepted findings (dependency audit is in CI; container and secret scanning still need explicit coverage).
- [x] Produce source SBOM, SHA-256 checksums, immutable backend/frontend image digests and keyless Cosign signatures. A separately signed annotated Git tag remains a release-owner step.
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
