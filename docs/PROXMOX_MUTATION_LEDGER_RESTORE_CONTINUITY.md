# Proxmox mutation-ledger restore continuity

**Status: design requirements only; not implemented.** The current production mutation lock is an operator-controlled environment setting. A MongoDB logical restore can roll mutation receipts back independently of the actual Proxmox effects. This document defines what a future automatic continuity guard must prove; it does not claim that the current application detects restores.

## Security objective

After any MongoDB restore, point-in-time recovery, rollback or replacement where the mutation ledger may be older than the Proxmox state, no mutating Proxmox request may be dispatched until continuity has been established or an operator has completed reconciliation.

The guard must fail closed when its evidence is missing, unavailable, malformed, inconsistent or unverifiable. A missing external anchor must never be treated as a first install if a deployment has previously enabled mutations.

## Why MongoDB-only watermarks are insufficient

A sequence number, latest receipt timestamp, hash chain or migration marker stored only in MongoDB is rolled back with the database. Comparing two values from the same restored database cannot prove that no newer mutation existed before the restore. A local file included in the same backup/restore set has the same limitation.

## Required trust boundary

A future implementation needs a durable mutation journal or anchor whose recovery and retention lifecycle is independent of MongoDB:

- It must survive MongoDB logical restore and point-in-time rollback.
- Its storage must not be included in the MongoDB backup or restored from the same recovery point.
- For host-loss and disaster-recovery claims, it must also survive loss or rollback of the ProxUI host; a local-only file is not sufficient evidence for that claim.
- It must provide atomic append/compare-and-set semantics across all backend instances that can dispatch mutations.
- Writes must be durably acknowledged before the corresponding Proxmox request can be sent.
- Entries must be integrity-protected and bound to deployment identity, operation ID, owner/server scope, target, request digest and a monotonic sequence. Raw idempotency keys, credentials and secret values must never be stored.
- Retention must not silently expire evidence needed to prove continuity. Loss of required history must lock mutations.

A remote append-only or object-lock-capable store may be suitable, but its consistency, retention, credential isolation and recovery properties must be verified before selecting a provider. A hash chain alone is tamper-evident only while a trusted chain head remains independently available.

## Required ordering and crash behavior

The implementation must define and test a write-ahead protocol spanning the external journal, MongoDB reservation and Proxmox dispatch. In particular:

1. No upstream dispatch may occur until the external journal has durably recorded the exact dispatch intent and MongoDB has durably recorded the matching `dispatching` transition.
2. If either persistence step fails, the request must not be sent upstream.
3. If the process stops after either persistence step, restart must not infer that the mutation was not sent and must not redispatch it.
4. An upstream response or UPID must be anchored before the application reports a durable terminal receipt. If either side is missing after a crash, the result remains unresolved.
5. External journal entries without matching MongoDB records, MongoDB dispatch records without matching external intents, sequence gaps, chain-head mismatches or conflicting outcomes must put the deployment into a mutation-locked state.
6. Reconciliation may update evidence and operational state only through a separately authorized workflow. It must not turn uncertainty into permission for automatic replay.

The exact protocol must account for the unavoidable crash windows between independent systems. It must not claim cross-system atomic transactions where none exist.

## Startup and restore requirements

- Verify the external anchor identity, integrity, latest sequence and availability before enabling any mutating route.
- Compare the complete retained dispatch history needed by the policy with MongoDB receipts; checking only the maximum timestamp or one watermark is insufficient unless a formally reviewed proof shows why older entries cannot be lost.
- Treat a new, empty or replaced anchor as an incident unless an explicit first-install initialization procedure is authorized and recorded.
- Keep read-only Proxmox access available where safe, while returning the existing non-cacheable mutation-lock response for all writes.
- Never automatically clear the lock after a restore, a successful database connection or a matching latest timestamp.
- Record operator identity, evidence reference and digest, decision, time and deployment identity for any manual continuity approval.

## Minimum verification matrix

| Scenario | Required result |
|---|---|
| MongoDB restored to a point before a dispatched operation | Startup remains locked; missing receipt is detected |
| MongoDB restored while external journal is intact | Journal/ledger mismatch is detected before mutation routes are enabled |
| External journal unavailable or credentials rejected | Startup remains locked |
| External journal truncated, replaced or chain head altered | Integrity/sequence verification fails closed |
| Process dies after durable intent but before dispatch | Restart does not redispatch; reconciliation is required |
| Process dies after Proxmox accepts the request but before receipt persistence | Restart does not redispatch; task/guest state is reconciled |
| Concurrent requests on multiple backend instances | Exactly one durable dispatch intent wins for a scoped idempotency key |
| Host loss followed by disaster recovery | Continuity is established from independently retained evidence, otherwise mutations remain locked |
| First installation | Explicit initialization is separate from restore recovery and is auditable |

## Release gate

This remains an open V1 reliability gate until the external trust boundary is selected, the protocol is independently reviewed, crash and restore tests pass, and a disposable Proxmox preproduction drill demonstrates that an older MongoDB restore cannot re-enable mutations. The current `PROXMOX_MUTATIONS_DISABLED` setting remains the manual fail-closed control; it is not automatic restore detection.
