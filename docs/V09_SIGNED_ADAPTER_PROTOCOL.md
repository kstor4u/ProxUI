# V0.9 signed adapter protocol — version 2, plan-only

This document specifies the V0.9 cryptographic boundary implemented by ProxUI. It does not authorize or implement remote installation, configuration, removal, rollback, or arbitrary command execution.

> The signed adapter envelope uses protocol version 2. The HIS mTLS status-agent API remains a separate protocol version 1; do not confuse the two version fields.

## Keys and trust

- Use Ed25519 signing keys. The adapter keeps its private key outside the repository and application configuration exports.
- ProxUI stores only the pinned public key, associated with one owner, Proxmox server, adapter instance and exact target.
- Key enrollment is pending until a signed disposable-preproduction attestation passes and an administrator explicitly activates the exact fingerprint.
- Key replacement and revocation are explicit administrator-reviewed operations. Trust is reloaded from MongoDB on every verification; revocation must fail closed immediately.
- Never accept a public key supplied by the request being verified. Never fetch keys or manifests from a user- or adapter-supplied URL.

## Signed plan request

The strict canonical JSON body contains:

- `protocolVersion: 2` and `kind: "plan-request"`;
- UUID `requestId`, 256-bit random hexadecimal `nonce`, `issuedAt` and `expiresAt`;
- `adapterId` and semver `adapterVersion`;
- exact target tuple (`serverId`, `guestType`, `guestId`, `instanceId`);
- SHA-256 `planDigest`.

The Ed25519 signature covers the canonical body without the signature field. The verifier validates the strict schema and signature against the pinned public key; requires the exact adapter identity, target tuple and plan digest; rejects issue times more than 30 seconds in the future, expired requests and lifetimes over five minutes; and records request ID and nonce in a durable, atomic replay store before any future dispatch is considered.

The envelope is limited to 16 KiB. Verification returns a request digest. V0.9 provides signing and verification primitives only: no route, queue worker or adapter dispatches this request.

## Signed receipt

A receipt contains `protocolVersion: 2`, `kind: "plan-receipt"`, unique UUID `receiptId`, matching `requestId` and nonce, `observedAt`, exact adapter identity and target tuple, matching plan digest, `effectState` (`not_started`, `verified_complete`, `ambiguous`) and at most 32 typed postconditions. Each postcondition has a bounded identifier, `passed`/`failed`/`unknown` status and optional SHA-256 evidence digest.

The signature covers every receipt field except signature. ProxUI verifies the pinned key, exact request/target/digest binding, originating request lifetime, timestamp freshness (default five minutes), strict schema and signature. It atomically consumes `receiptId` in a durable replay store; a failed or duplicate consume rejects the receipt. Receipt evidence is retained for 180 days. A receipt is evidence, not an instruction to retry or mutate.

## Reconciliation rules

- `not_started` may support an explicit human decision that no effect occurred, only when all required evidence is present.
- `verified_complete` requires every required postcondition to be passed.
- `ambiguous`, any failed/unknown postcondition, stale evidence, signature failure, target mismatch or replay keeps the plan blocked.
- Never infer success from process exit status alone. Never automatically retry an ambiguous operation.
- Keep the existing V0.6 explicit human reconciliation and target lock semantics. This protocol does not release locks automatically.

## V0.9 security boundary

The signed request and receipt contracts are validation primitives only. HIS remains status-only / plan-only; the manifest rejects `apply` and `rollback`. The new `prepare` and `verify` capabilities are explicitly read-only: prepare is a preflight without reservation or target changes, and verify inspects postconditions without repair.

No signed envelope can dispatch a remote mutation in V0.9. Any future mutating adapter requires a separate protocol version, disposable preproduction, independent security review, tested revocation/rotation and an explicit human GO.

## Key rotation, revocation and emergency stop

Key rotation is deliberately fail-closed and does not allow overlapping active identities for one adapter instance:

1. Generate a new Ed25519 key pair outside ProxUI; keep the private key offline or in the adapter's protected key store.
2. Register the new public key as `pending`, bound to the same owner, instance and exact target. Verify its SHA-256 fingerprint out of band.
3. Submit a signed disposable-preproduction attestation for the new fingerprint and obtain explicit administrator approval.
4. Revoke the currently active fingerprint using the exact `REVOKE <fingerprint>` confirmation. The unique active-key index prevents two active keys for one instance.
5. Activate the new pending key using the exact `ACTIVATE <fingerprint>` confirmation. If activation fails, the adapter remains untrusted; do not weaken the unique index or silently fall back.
6. Verify a fresh signed plan request against the new key and confirm the old key is rejected.

There is an intentional trust gap between revoking the old key and activating the new one. To roll back a failed rotation, enroll the previous public key again as a new pending record, repeat the disposable-preproduction attestation and approve it explicitly; a revoked record is never reactivated.

Emergency stop uses the exact `STOP <instanceId>` confirmation and revokes every pending and active key for that instance. Then stop/disable the agent service and remove its firewall allowance. The preproduction runbook documents the host-side rollback steps.

## Persistent anti-replay storage

Owner-scoped MongoDB records persist request IDs/nonces and signed receipt IDs. Unique indexes enforce atomic one-time consumption; request nonces expire at the signed request expiry, while receipt evidence is retained for 180 days. The stored receipt includes its exact target, request ID, nonce, plan digest, effect state, postconditions and signature digest. Persistence errors fail closed. These helpers are not wired to a dispatch route, and their outputs do not trigger reconciliation or mutation.
