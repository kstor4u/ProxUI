# V0.9 signed adapter protocol (plan-only)

This document specifies the V0.9 cryptographic boundary. It does not authorize or implement remote installation, configuration, removal, rollback, or arbitrary command execution.

## Keys and trust

- Use Ed25519 signing keys. The adapter keeps its private key outside the repository and application configuration exports.
- ProxUI stores only the pinned public key, associated with one owner, Proxmox server, adapter instance and target.
- Key enrollment, replacement and revocation are explicit administrator-reviewed operations. A revoked key must fail closed immediately.
- Never accept a public key supplied by the request being verified. Never fetch keys or manifests from a user- or adapter-supplied URL.

## Signed plan request

The canonical JSON body contains protocolVersion 1, kind plan-request, a UUID requestId, a 256-bit random hexadecimal nonce, issuedAt, expiresAt, the exact target tuple (serverId, guestType, guestId, instanceId) and the 64-character lowercase SHA-256 planDigest.

The Ed25519 signature covers the canonical body without the signature field. The verifier validates the strict schema and signature against the pinned public key; requires the exact target tuple and plan digest approved by ProxUI; rejects issue times more than 30 seconds in the future, expired requests and lifetimes over five minutes; and records request ID and nonce in a durable, atomic replay store before any future dispatch is considered.

V0.9 provides the deterministic signing and verification contract only. It does not dispatch requests to an agent.

## Signed receipt

A receipt contains protocolVersion 1, kind plan-receipt, unique UUID receiptId, matching requestId, observedAt, exact target tuple, matching plan digest, effectState (not_started, verified_complete, ambiguous) and at most 32 typed postconditions. Each postcondition has a bounded identifier, passed/failed/unknown status and optional SHA-256 evidence digest.

The signature covers every receipt field except signature. ProxUI must verify the pinned key, exact request/target/digest binding, timestamp freshness (default five minutes), strict schema and signature. It must atomically consume receiptId in a durable replay store; a failed or duplicate consume rejects the receipt. A receipt is evidence, not an instruction to retry or mutate.

## Reconciliation rules

- not_started may support an explicit human decision that no effect occurred, only when all required evidence is present.
- verified_complete requires every required postcondition to be passed.
- ambiguous, any failed/unknown postcondition, stale evidence, signature failure, target mismatch or replay keeps the plan blocked.
- Never infer success from process exit status alone. Never automatically retry an ambiguous operation.
- Keep the existing V0.6 explicit human reconciliation and target lock semantics. This protocol does not release locks automatically.

## V0.9 security boundary

Signed request and receipt contracts are validation primitives only. No route, queue worker or adapter may turn them into remote mutation in V0.9. HIS remains status-only / plan-only. Any future mutating adapter requires a separate version, disposable preproduction, independent security review, tested revocation/rotation and an explicit human GO.

## Persistent anti-replay storage

PR #209 adds owner-scoped MongoDB records for request IDs/nonces and signed receipt IDs. Unique indexes enforce atomic one-time consumption; request nonces expire at the signed request expiry, while receipt evidence is retained for 180 days. The stored receipt includes its exact target, request ID, plan digest, effect state, postconditions and signature digest. Persistence errors fail closed. These helpers are not wired to a dispatch route, and their outputs do not trigger reconciliation or mutation.
