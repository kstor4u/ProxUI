# HIS ambiguity reconciliation and postcondition receipts — V0.6

## Safety boundary

This workflow records and verifies evidence only. It does not execute, retry, resume, install, reconfigure, update or remove a HIS service. The existing execute and resume routes remain fail-closed (423), and executionAvailable remains false.

## Declaring ambiguity

An administrator can move an approved, locked plan to execution-ambiguous only after supplying:
- a reference in the form ticket:ID, change:ID or incident:ID;
- a one-line evidence summary, bounded to 500 characters and rejected if it resembles a PEM block, bearer token or credential assignment;
- the exact confirmation phrase AMBIGUOUS <serviceId>.

The plan lock is retained. Its TTL is moved far into the future so an ambiguous record cannot disappear and silently release the target lock.

## Versioned postcondition receipt

An administrator can request a read-only observation. The server fetches the owner-scoped Proxmox inventory and HIS runtime registry, then stores a schemaVersion 1 receipt containing:
- exact planDigest and target identity (serverId, guest type, guest ID, instanceId);
- observation timestamp and evidence digest;
- checks for complete target inventory, exact guest presence, unique runtime identity and fresh application health;
- result passed, failed or unknown.

V1 can confirm an applied **install** only when the target inventory is complete, the exact guest is present, one exact runtime identity exists and the service observation is fresh and healthy. Reconfigure, update and remove currently produce an unknown operation-specific postcondition; they cannot be reconciled as applied automatically.

## Human decisions

- confirmed-applied: accepted only for an install with a stored, passed receipt matching the exact plan digest and target. The plan becomes reconciled-applied and the lock is released.
- confirmed-not-applied: requires the administrator's evidence reference and summary. This is an explicit human attestation, not an automated inference. The plan becomes reconciled-not-applied and the lock is released.
- still-ambiguous: decision and evidence are appended to the journal; the plan remains execution-ambiguous and the lock is retained.

Every declaration, receipt and decision is also written to the ProxUI audit log. Reconciled records are retained for 30 days; ambiguous records are not expired automatically.

## API

- POST /api/his/plans/:planId/mark-ambiguous
- POST /api/his/plans/:planId/postconditions
- POST /api/his/plans/:planId/reconcile

All three routes require an authenticated administrator, strict schemas and owner-scoped plan lookup. Evidence references are identifiers, not uploaded logs. No browser-supplied receipt is trusted.

## Remaining limitation

No worker is active and no operation is executed by ProxUI. A receipt is based on live read-only inventory/runtime evidence, not a Proxmox disposable-lab run or independent security approval. The feature must not be interpreted as production authorization.
