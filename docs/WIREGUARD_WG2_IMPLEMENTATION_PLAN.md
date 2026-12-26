# WireGuard WG-2 — implementation plan

**Status:** WG-2 provider and credential-store primitives are implemented and merged, but are not wired into a runtime workflow or exposed through an API. Backup policy and independent review remain enablement gates.  
**Parent decision:** [WIREGUARD_MANAGEMENT_DESIGN.md](WIREGUARD_MANAGEMENT_DESIGN.md)

## Scope of this tranche

WG-2 adds host-local identity-preparation primitives only. They remain unreachable from the HTTP API and are not invoked by a runtime workflow until the cryptographic provider, storage adapter, service permissions, backup exclusions, and tests have been reviewed together. WG-1 profile validation remains independent.

This tranche selects Node's built-in `node:crypto` backed by OpenSSL X25519. It deliberately avoids a third-party curve dependency and does not use Node's generic `generateKeyPair` API. Raw 32-byte private scalars are imported through a fixed PKCS#8 X25519 DER prefix; public keys are extracted from a validated SPKI export. The implementation is covered by the RFC 7748 Alice known-answer vector and applies the same private-scalar clamping rules as `wireguard-tools`.

## Provider selection gate

Provider decision: Node's maintained OpenSSL X25519 implementation, accessed through `createPrivateKey` / `createPublicKey` and fixed DER prefixes. No additional npm dependency is required.

The provider must:
- generate cryptographically secure 32-byte private keys using the operating system CSPRNG;
- derive the public key using WireGuard-compatible X25519 semantics;
- expose raw 32-byte key material without text conversion or implicit format changes;
- pass published WireGuard key vectors and cross-checks against an independent implementation;
- have a maintained release, acceptable license, and no known unpatched critical/high vulnerability at the selected version;
- document whether secret buffers can be cleared and what copies the runtime may retain.

Do not use a shell command, spawn/exec, a user-supplied executable, an arbitrary D-Bus method, Node's generic `generateKeyPair`, or hand-written curve arithmetic. If the required OpenSSL X25519 provider is unavailable, WG-2 fails closed.

## Credential-store contract

The store is a host-agent internal module, not an API or backend service.

- Fixed directory: `/var/lib/proxos-network-agent/credentials`; callers cannot select a path or filename.
- Directory must be a real directory, owned by the dedicated `proxos-net-agent:proxos-net-agent` service identity, mode `0700`; reject symlinks, unexpected owner, group/world permissions, and non-directory path components. The current agent is intentionally unprivileged, so do not claim root ownership or run the entire agent as root merely to satisfy the storage contract.
- Credential files contain only the canonical 32-byte private key representation required by the selected provider; owner `proxos-net-agent:proxos-net-agent`, mode `0600`.
- Identity names are generated internally from a cryptographically random identifier and validated against a narrow fixed format.
- Creation is atomic and no-clobber: create a unique temporary file in the verified directory, write all bytes, fsync the file, atomically publish without replacing an existing identity, fsync the credential directory and its parent after first creation, then remove temporary artifacts.
- Never follow symlinks. Never overwrite an existing identity. Rotation and deletion are separate future operations.
- On every failure, close descriptors and remove temporary files where possible. Do not include key bytes, filenames containing secret material, or raw filesystem errors in returned messages.
- Keep key material in memory only for the shortest practical interval. Clear mutable buffers in `finally`; document that JavaScript garbage collection and provider internals prevent a hard zeroization guarantee.
- The store returns only a non-secret opaque identity reference and the public key. The only read path is a scoped internal callback; its mutable private-key buffer is cleared before the callback wrapper resolves, and no secret value is returned.

## Service and backup boundary

- The systemd unit must declare `StateDirectory=proxos-network-agent` and `StateDirectoryMode=0700`, allowing systemd to create `/var/lib/proxos-network-agent` for the unprivileged service identity. The credential subdirectory must be created and checked with mode `0700`; no broader writable path may be granted.
- The agent must not gain broad filesystem access. `ProtectSystem=strict` remains enabled; writable state is limited to `/var/lib/proxos-network-agent` through systemd's `StateDirectory` exception.
- Credential files must be excluded from application exports, support bundles, diagnostics, logs, telemetry, MongoDB, task history, audit records, and installer output.
- Backup policy must be explicit: either encrypted host-level backup with separately controlled recovery keys, or documented exclusion and regeneration. Never silently include plaintext credentials in ordinary ProxUI backups.
- No secret-bearing input is accepted by the backend, browser, or agent HTTP socket.

## Required tests before WG-2 can be enabled

Use injected filesystem and cryptographic-provider interfaces; tests must not need root or a real NetworkManager daemon.

1. Provider vectors: known private/public pairs, random generation, canonical base64, malformed provider output.
2. Filesystem: correct owner/modes; reject symlinked directory/file, wrong owner, permissive modes, regular-file parent, and path traversal.
3. Atomicity: simulated short write, write failure, fsync failure, publish collision, and cleanup of temporary files.
4. No-clobber: repeated identity creation cannot replace the original credential.
5. Redaction: private bytes do not appear in thrown errors, logs, audit events, HTTP responses, or test diagnostics.
6. Memory handling: mutable input/output buffers are cleared on success and all failure paths; document provider/runtime copies.
7. Static boundary: no child-process imports or shell execution; no new API route; no backend/MongoDB dependency.
8. Packaging: systemd state directory, permissions, backup exclusions, and upgrade behavior are validated by installer tests.

## Exit criteria

WG-2 is complete only when provider selection is justified with test vectors and dependency review, the credential store passes the full adversarial suite, systemd and backup boundaries are verified, and an independent review approves the exact implementation. Until then, no private-key generation, storage, import, profile creation, or tunnel activation is exposed or enabled.
