# HIS signed adapter protocol v2

Protocol v2 is a signed, bounded review/inspection contract. It does not authorize installation, configuration changes, arbitrary commands, apply or rollback.

## Signed plan request

The Ed25519-signed request contains:

- `protocolVersion: 2` and `kind: plan-request`
- A UUID `requestId` and a 64-character hexadecimal `nonce`
- `issuedAt` and `expiresAt` timestamps
- Exact `adapterId` and strict SemVer `adapterVersion`
- Exact Proxmox target: `serverId`, `guestType`, `guestId` and `instanceId`
- The SHA-256 `planDigest`

Verification checks the signature, exact target, adapter identity/version, clock skew and expiry. Request lifetime is capped at five minutes; future issue times beyond 30 seconds are rejected. The request ID and nonce are consumed atomically in the persistent replay store before any future dispatch could be considered.

## Signed receipt

A receipt contains:

- `protocolVersion: 2` and `kind: plan-receipt`
- A UUID `receiptId`, originating `requestId` and the exact originating `nonce`
- `observedAt`, exact adapter identity/version, exact target and plan digest
- `effectState`: `not_started`, `verified_complete` or `ambiguous`
- At most 32 postconditions, each with a bounded identifier, `passed`/`failed`/`unknown` status and optional SHA-256 evidence digest

Verification rejects stale/future receipts, mismatched request/nonce/adapter/target/digest and invalid signatures. The originating request must already exist in the owner-scoped replay store, and the receipt observation time must fall inside that request's validity window. The caller consumes the receipt ID atomically in persistent storage; duplicate receipt IDs are rejected. The default maximum receipt age is five minutes (hard maximum 24 hours).

## Common constraints

- The canonical signed body is limited to 16 KiB and unknown fields are rejected.
- Adapter identity is part of the signed body; a key valid for one adapter/version cannot be replayed as another.
- Request IDs and nonces are stored owner-scoped with unique indexes and TTL cleanup. A unique owner/request index permits at most one persisted receipt per consumed request; receipt IDs are also unique and expire through TTL cleanup.
- Signature encoding is Ed25519 with base64url output.
- The adapter manifest exposes only `status`, `inspect` and `plan`; status-only adapters may expose only status.
- The protocol has no `apply`, `rollback`, shell, command, arbitrary path or secret-material capability.

## Operational gate

Protocol v1 envelopes are rejected by the v2 verifier; previously stored v1 receipts lack the v2 adapter/nonce provenance and cannot be reconciled as v2 evidence. The current protocol helpers verify and persist signed envelopes. They do not dispatch work. The HIS mutating worker remains disabled and absent from the normal deployment path. Any future mutation requires a separate protocol revision, threat model, disposable preproduction evidence, independent security review and explicit human GO.
