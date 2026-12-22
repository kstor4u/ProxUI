# V0.9 HIS adapter key lifecycle and emergency stop

This is an operational control specification for the non-mutating adapter protocol. It does not activate the agent or authorize remote changes.

## Key inventory

- Maintain an inventory of each adapter instance, owner, Proxmox server, target tuple, key ID, public-key fingerprint, creation time, expiry and status.
- Keep Ed25519 private keys on the adapter host in a root-owned, read-only-to-unprivileged-users location. Never commit private keys, include them in exports, or place them in MongoDB.
- Pin public keys server-side to the exact adapter instance and target. A key must never be accepted merely because its signature is mathematically valid.
- Separate development, disposable pre-production and production keys. Never reuse a key between environments.

## Rotation procedure

1. Create a new Ed25519 key pair on the adapter host using an approved offline procedure. Do not overwrite the current key.
2. Register the new public key under a new key ID, scoped to the same adapter instance and target, with status pending.
3. Verify the fingerprint through an independent trusted channel and require an administrator approval recorded in the audit log.
4. Schedule a short cutover window. The trust registry allows exactly one active key per adapter instance: revoke the old key ID first, then activate the new key ID with its exact fingerprint confirmation.
5. Confirm new-key request and receipt verification, freshness checks and replay-store behavior in disposable pre-production.
6. Recheck that requests and receipts signed by the revoked key are rejected immediately; no in-process key cache may keep it trusted.
7. Retain the old public key and audit metadata as revoked historical evidence; securely destroy the old private key after the rollback window. Expect a brief verification outage during cutover.

Never rotate by replacing key material under an existing key ID. Never permit two active keys for one adapter instance. Never accept a key ID supplied by an untrusted request as a trust anchor.

## ProxUI trust registry API

The admin API exposes the lifecycle without returning private key material:

- `POST /api/his/adapter-trust-keys`: enroll a PEM Ed25519 public key as pending, bound to one owner, instance and exact target.
- `POST /api/his/adapter-trust-keys/:keyId/activate`: activate only with the exact `ACTIVATE <fingerprint>` confirmation.
- `POST /api/his/adapter-trust-keys/:keyId/revoke`: revoke only with the exact `REVOKE <fingerprint>` confirmation.
- `POST /api/his/adapter-trust-keys/instance/:instanceId/emergency-stop`: atomically revoke every pending/active key for that instance with `STOP <instanceId>`.

The registry enforces at most one active key per adapter instance and resolves trust from MongoDB for every verification. Emergency stop revokes ProxUI trust immediately; it does not stop the remote systemd process or alter the host firewall, which remain separate incident-response steps.

## Revocation

- Revocation is a deny-first state transition. The verifier must consult current server-side key status for every signed request and receipt; cached trust must not outlive the configured revocation propagation bound.
- A missing, disabled, expired or revoked key is rejected. Unknown key IDs are not fetched from external sources.
- Revoke on suspected private-key exposure, adapter host compromise, target reassignment, owner removal or unexplained signature/replay anomalies.
- Record actor, reason, key ID, adapter instance, target, timestamp and resulting trust state. Do not log private key bytes or signed secret-bearing payloads.

## Emergency stop

1. Disable the adapter instance in the server-side trust registry and revoke all its key IDs.
2. Block the adapter source IP at the Proxmox host firewall and stop the HIS agent service on the disposable/pre-production host; for any future production use, follow the incident commander’s approved host procedure.
3. Disable the corresponding ProxUI connector configuration and prevent new requests from being created.
4. Preserve logs, request IDs, receipt IDs, key fingerprints and audit events. Do not delete the replay store or evidence database during containment.
5. Mark every in-flight or unconfirmed operation ambiguous. Do not automatically retry, roll back or release target locks.
6. Restore service only after key replacement, host integrity review, replay-store integrity verification, complete pre-production retest and explicit human GO.

## Rollback

- Rollback of a key rotation means re-enrolling a newly generated key pair under a new key ID after investigation; it never means reactivating a suspected compromised private key.
- Rollback of a future deployment operation must be a separately reviewed, target-bound, signed plan with its own preview, backup evidence, postconditions and human approval.
- An ambiguous effect remains blocked until an administrator records a reconciliation decision supported by fresh signed evidence.

## Required evidence before any future activation

- [ ] New and old key IDs tested, including immediate revocation and rejection of the old key.
- [ ] Wrong-target, wrong-instance, expired, future-dated, altered-signature and replayed envelopes rejected.
- [ ] Replay-store atomicity and persistence tested across process restart.
- [ ] Emergency stop blocks new work and preserves existing evidence.
- [ ] Backup/restore of trust metadata and replay state tested.
- [ ] Disposable Proxmox pre-production matrix completed and independently reviewed.
- [ ] Explicit human GO recorded for the exact release, agent build, target and firewall scope.

Until all gates pass, the HIS adapter remains status-only / plan-only and all remote mutation remains disabled.