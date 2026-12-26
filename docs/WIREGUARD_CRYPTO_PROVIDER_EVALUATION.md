# WireGuard WG-2 — cryptographic provider evaluation

**Decision:** select `@noble/curves` X25519 as the preferred implementation candidate, subject to the compatibility and dependency gates below. This is a provider selection, not permission to expose key generation or mutate host networking.

## Why this candidate

- The project exposes X25519 through `@noble/curves/ed25519.js`, with `keygen()` and `getPublicKey()` APIs.
- The implementation documents RFC 7748 conformance and includes RFC 7748 and Wycheproof X25519 test vectors.
- The project publishes independent audit information: version 2.3.0 was audited by Trail of Bits in August 2026 with the stated scope covering the whole library. Earlier audits covered selected modules.
- The host agent uses Node.js 22.12+, so the package's modern ESM API is compatible with the agent architecture.

References:
- https://www.npmjs.com/package/@noble/curves
- https://github.com/paulmillr/noble-curves
- https://www.rfc-editor.org/rfc/rfc7748

## Version policy

Do not blindly take the newest release. The published package page currently reports 2.5.2, while the explicitly described whole-library audit is for 2.3.0. Before adding a dependency:
1. Review the changelog and security advisories between the audited release and the candidate release.
2. Run the repository's production dependency audit against the exact pinned version.
3. Prefer the latest version whose changes and advisories have been reviewed; record the exact version and npm integrity in the lockfile.
4. Re-run the audit on every dependency update.

No dependency is added by this evaluation document.

## WireGuard key-format compatibility

The provider's X25519 operation is RFC 7748-compatible, but that alone does not establish byte-for-byte compatibility with the WireGuard `wg genkey` output format.

The adapter must:
- obtain 32 bytes from Node's `node:crypto` CSPRNG;
- apply the WireGuard/X25519 scalar clamping rules to the stored private bytes;
- derive the public key using the provider's X25519 implementation;
- verify exact public-key output against RFC 7748 known-answer vectors and independent WireGuard/libcurve25519 vectors;
- encode both keys as canonical standard base64 of exactly 32 bytes;
- never log, serialize, return through HTTP, or persist the private key outside the credential-store boundary.

The adapter must not use a generic Ed25519 key, an Ed25519-to-X25519 conversion, WebCrypto PKCS8/SPKI encodings, or an unreviewed hand-written curve implementation.

## Required proof before dependency adoption

1. A fixed RFC 7748 vector produces the exact expected X25519 public key.
2. A WireGuard-generated known-answer pair produces the same public key from the stored private-key bytes.
3. Generated private keys are exactly 32 bytes, clamped before persistence, and have canonical base64 output.
4. Public keys are exactly 32 bytes and canonical base64.
5. Tests verify the CSPRNG source is called for every new key and that a failed derivation clears the mutable private buffer.
6. Exact package version, license, transitive dependency, audit result, and npm integrity are recorded.
7. No HTTP endpoint, backend route, MongoDB model, log, receipt, task record, or telemetry field can carry private key material.

## Current capability boundary

WG-1 profile validation is pure and already merged. WG-2 remains unimplemented: there is no key-generation endpoint, no private-key storage, no profile write, and no tunnel activation. The next code change should be a private host-agent adapter and isolated tests only, followed by the fixed-path credential store in a separate reviewable change.
