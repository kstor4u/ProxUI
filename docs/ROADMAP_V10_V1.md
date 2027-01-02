# ProxUI V0.10 → V1.0 release gates

This document defines the remaining integration and release work after the V0.9 catalogue, declarative template and deployment-preview foundations. It is a gate list, not a claim that the items are already complete.

## V0.10 — close the operator workflow

### Deployment planning
- [x] Build previews from server-side Proxmox inventory only; never trust client-supplied capacity, guest inventory, bridge or storage facts.
- [x] Persist a single normalized inventory snapshot and bind its digest, template digest, catalog digest, policy digest and exact target into the plan.
- [x] Revalidate immediately before approval; use compare-and-set on owner, plan digest, state and expiry.
- [x] Record who approved, when, the exact effects reviewed and the confirmation phrase.
- [x] Keep blocked/unknown previews non-approvable; never convert unknown evidence into a pass.
- [x] Visualize the deterministic dependency resolution order and validate required fields, primitive types, safe integers, minimum/maximum bounds, string lengths and declared allowed values inline in the deployment wizard.
- [x] Add multi-target planning only after single-target preview/approval is stable; bound concurrency and stop-on-error semantics.

### Adapter and agent boundary
- [x] Define a signed, versioned, target-bound adapter envelope and strict capability negotiation.
- [x] Bind every request and receipt to server ID, guest type, guest ID, adapter ID/version, plan digest and a unique nonce.
- [x] Add anti-replay, key rotation, revocation, bounded payloads, deadlines and output limits.
- [x] Implement HIS status/inspect/plan-only comparison and simulation; no apply/rollback capability is accepted by the current contract.
- [x] Require signed receipts and independently verified postconditions before any future state transition.
- [x] Keep the mutating worker disabled by default and absent from the normal deployment path.

### Operator experience
- [x] Complete the wizard: application/version, target, resource profile, network, storage, parameters, secret references and final review.
- [x] Show current vs desired state, compatibility evidence, blockers, unknowns, effects and rollback plan.
- [x] Add owner-scoped timeline events for preview creation/reuse, invalidation, expiry, approval and revocation.
- [ ] Extend the deployment timeline with job/receipt reconciliation events when execution is enabled after the disposable preproduction and security gates.
- [x] Add export links and immutable audit references to every plan.
- [x] Add accessible empty/loading/error states and mobile layouts.

## V1.0 — production readiness

### Security
- [ ] Independent security review of authentication, session/CSRF/Origin controls, role boundaries and owner isolation.
- [ ] Verify all secret-bearing fields are encrypted at rest, never logged, never exported and never returned by APIs. The production-like Compose smoke verifies application-secret POST/GET responses omit plaintext, ciphertext, IV and authentication tags, checks no-store on secret creation, confirms encrypted persistence and scans backend logs. `ServerConnection` and `ApplicationSecret` schema tests enforce default-query exclusion and serialization redaction for encrypted components; `User` now also redacts password hashes and the internal bootstrap marker from JSON/object serialization even when explicitly selected. Independent review of every secret-bearing field, log and export path remains required.
- [x] Add schema-level regression tests that keep application-secret ciphertext/IV/authentication tags, HIS trust-key PEM material and user password hashes out of default Mongoose projections.
- [x] Reject symlinked runtime-path ancestors, signing-keyring paths, certificate-issuer inputs, operation-store SQLite paths and preflight-config ancestors; regression coverage is merged in PRs [#511](https://github.com/kstor4u/ProxUI/pull/511), [#512](https://github.com/kstor4u/ProxUI/pull/512), [#514](https://github.com/kstor4u/ProxUI/pull/514), [#515](https://github.com/kstor4u/ProxUI/pull/515) and [#516](https://github.com/kstor4u/ProxUI/pull/516). Full trusted-parent ownership/write-permission checks are also merged for preflight configuration, the signing keyring and certificate issuance in PRs [#517](https://github.com/kstor4u/ProxUI/pull/517), [#518](https://github.com/kstor4u/ProxUI/pull/518) and [#519](https://github.com/kstor4u/ProxUI/pull/519). This is code-level regression evidence, not an independent security review.
- [x] Redact exception messages, stacks and attached data from API and database-startup logs; only fixed error categories are emitted.
- [x] Apply the API `no-store` policy before CORS, JSON body parsing, session and CSRF middleware; integration tests cover preflight and malformed-JSON error responses.
- [x] Mark accounts pending before owner-data erasure, invalidate HTTP and Socket.IO sessions, and verify all 26 cleanup queries are owner-scoped.
- [x] Document key generation, offline compare-and-set rotation, protected recovery copies and emergency credential/certificate revocation.
- [x] Add regression coverage for HTTPS-only Proxmox URL parsing, literal IPv4, port 8006, explicit CIDR allowlists and reserved-range denylisting.
- [x] Verify HIS mTLS client identity binding, URI SAN validation and hot certificate revocation through protocol tests.
- [x] Add fail-closed authentication regression tests proving that database lookup failures are forwarded to error handling and never grant user or administrator access.
- [ ] Validate Proxmox TLS certificate-chain and IP-SAN behavior against the exact release configuration during disposable preproduction certification. CI also exercises disposable local TLS handshakes with a trusted CA and matching/mismatched IP-SAN certificates; this fixture does not replace release-specific preproduction certification.
- [ ] Verify there is no remote shell, arbitrary command, arbitrary path or unbounded URL execution surface. CI now runs an AST regression guard over every runtime Python module under `installer/agent/` (including the HTTP server and manifest verifier), rejecting dynamic `eval`/`exec`, shell helpers, `shell=True`, async subprocess launch APIs, `os.posix_spawn`/`os.startfile` and `pty.spawn` (including imported aliases), plus star imports from process/shell/dynamic-code modules; this static guard is evidence, not a substitute for independent security review of all execution and path boundaries.
- [ ] Keep remote mutating execution disabled until disposable preproduction, independent review and explicit human GO are recorded.

### Reliability and operations
- [ ] Validate clean install, upgrade from the previous supported version and rollback on a disposable environment.
- [x] Verify MongoDB indexes, readiness/liveness behavior and recovery after database interruption through the Compose runtime smoke test.
- [x] Add versioned, checksum-verified startup migrations with fail-closed startup and idempotent index creation; the Compose smoke verifies all three persisted migration IDs/checksums and the Proxmox mutation-ledger indexes after backend restart and MongoDB logical restore. Destructive data migrations remain gated by a separate backup/recovery review.
- [x] Cover failure of the migration ledger index and completion-record write; either failure aborts startup rather than reporting a migration as applied.
- [x] Exercise MongoDB logical backup creation and restore in the production-like Compose smoke; [ ] complete scheduled off-host backup, restore-drill and recovery-objective validation. A Restic runner, protected configuration example, root-owned systemd service/timer with a private writable cache directory and additional systemd sandbox restrictions, CI safety tests, and a real local-Restic backup/restore integration are implemented. CI seeds 13 distinct monthly snapshots, runs the configured `forget --prune` policy against a disposable local repository, and verifies that the oldest monthly snapshot is actually removed; the runner groups retention by host and tags so changing stdin archive filenames do not split snapshots into separate retention groups. This proves the configured pruning behavior against local Restic, not against the configured remote destination. The remote destination, remote retention outcome, scheduled off-host execution and isolated restore still require operator evidence.
- [x] Add a process-wide Proxmox API concurrency ceiling (32 active requests, 128 queued) and reject overload with a sanitized HTTP 503; regression tests cover cross-client concurrency and queue saturation. A slot remains held through successful response-body consumption and is released on EOF, cancellation, stream/fetch errors, bodyless responses and discarded PUT bodies; bounded JSON parsing releases the lease in `finally`.
- [x] Start Proxmox network deadlines only after queue admission; regression coverage proves a queued request still has a live timeout signal after waiting beyond its configured network deadline.
- [x] Cover partial transport outages, semaphore-slot recovery, overload propagation on DELETE, and no-automatic-retry behavior for mutating calls. The client deliberately does not retry mutations; this is not an idempotency-key guarantee.
- [ ] Complete and certify end-to-end idempotency keys/receipts for every mutating Proxmox route before introducing retry or replay. The implementation includes the durable scoped ledger, canonical digests, atomic reservation/CAS dispatch, owner-scoped receipt lookup, all guest lifecycle/config/network/resize/create/snapshot/backup mutation routes, owner-deletion cleanup and browser key retention. Unit fault-injection tests cover reservation/CAS failures, ambiguous upstream outcomes and receipt-write failures. The retention policy is now explicit: no TTL, receipts persist until owner deletion, and database restore without proven ledger continuity must keep mutations disabled pending reconciliation. The MongoDB replica-set concurrency test is now part of CI and proves one dispatch reservation across 24 simultaneous requests. A separate Node worker also exits abruptly after the durable `dispatching` CAS; a restarted process observes `in_progress` and cannot redispatch. If the upstream response supplied a valid UPID but the success receipt write fails, the `unknown` receipt now preserves that UPID for read-only reconciliation, with validation and regression coverage; it never enables a replay. Remaining: a disposable Proxmox kill during actual transport/after Proxmox acceptance (CI now also kills a worker after a controlled HTTP upstream fixture accepts the request and withholds its response), restore-continuity enforcement, operational verification of the new admin evidence-annotation workflow, full task/guest-state reconciliation and independent review. The admin workflow records a one-time evidence reference/digest on an unknown receipt but deliberately leaves its state unknown and cannot authorize redispatch. Production mutation middleware now fails closed unless `PROXMOX_MUTATIONS_DISABLED=false` is explicitly set, and the backend environment template ships with the lock enabled; this is a configuration guard, not automatic restore detection, so the isolated restore drill and signed ledger-continuity approval remain mandatory. The production-like Compose API smoke now also authenticates an administrator, supplies valid CSRF signals and verifies a guest mutation is rejected with HTTP 423 while the explicit lock is enabled; unit tests separately verify the production default fails closed when the setting is absent or malformed. See [the contract and verification matrix](./PROXMOX_MUTATION_IDEMPOTENCY_CONTRACT.md).
- [x] Publish operator runbooks for install, upgrade, backup/restore, credential rotation, incident response and rollback.

### Release engineering
- [x] Add an exact-commit CI gate to the tag release workflow; green status is still required on the release commit before publishing.
- [x] Add production-like API end-to-end coverage for login, owner isolation, signed catalog trust, encrypted Proxmox credentials and cross-owner preview rejection.
- [x] Maintain backend service-level regression coverage for preview creation, stale invalidation, approval compare-and-set and JSON/Markdown exports.
- [x] Run dependency, container and secret-scanning audits; CI now runs npm production audits, Gitleaks over tracked source, and Trivy HIGH/CRITICAL scans of both final images (unfixed findings are reported separately).
- [x] Produce source SBOM, SHA-256 checksums, immutable backend/frontend image digests and keyless Cosign signatures. The signed annotated tag procedure is documented and remains a release-owner step.
- [x] Publish a configuration reference, operational limitations, a Proxmox compatibility/certification matrix and auto-generated GitHub release notes. Exact Proxmox builds remain uncertified until a release-specific validation record is attached.
- [x] Enforce the V1.0 roadmap as a release-time gate; CI tests that unchecked or missing gates block publication. The exact-commit evidence checker also rejects contradictory release decisions, descriptive pending/TBD values and bracketed template placeholders.
- [x] Harden the local release-artifact verifier against symlinked release directories and symlinked/non-regular required artifacts; CI regression tests ensure checksum-valid symlink targets are still rejected.
- [x] Require release-gate roadmap and exact-commit evidence inputs to be regular files, rejecting symlinked ancestors and `..` traversal with CI regression coverage (PR #522).
- [ ] Perform a release-candidate installation and smoke test before publishing V1.0.

## Post-V1 — installable service catalogue expansion

These are planned catalogue additions, not V1 release gates. Each service must use the declarative catalogue and deployment-preview workflow; no service may bypass compatibility checks, secret references, backup policy or operator approval.

- [ ] Add **Forgejo** as a self-hosted Git forge (GitHub-like) installable service. Initial scope: repository hosting, web UI, Git over SSH/HTTPS, persistent data, reverse-proxy/TLS integration, upgrade and backup/restore runbooks. Keep CI runners and public multi-tenant hosting out of the initial service scope until their isolation and resource controls are designed.

## Non-negotiable release invariants

1. A preview is not an approval.
2. An approval is not an execution.
3. A successful adapter response is not proof of completion; postconditions and receipts must be verified.
4. Unknown inventory or policy evidence blocks approval.
5. Every read and mutation is owner-scoped, role-checked and audited where applicable.
6. Secret plaintext never appears in plans, logs, audit records, exports or browser responses.
7. No remote mutating deployment is enabled by default.
