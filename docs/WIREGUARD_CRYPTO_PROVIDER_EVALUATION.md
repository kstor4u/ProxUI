# WireGuard WG-2 — cryptographic provider evaluation

**Decision:** use Node.js `node:crypto` backed by OpenSSL's native X25519 implementation as the preferred provider. No third-party cryptographic dependency is needed. The implementation uses raw 32-byte WireGuard private keys wrapped in the standard X25519 PKCS#8 import structure, then extracts the 32-byte public key from the corresponding SPKI export. The DER wrappers are fixed constants and are covered by known-answer tests.

This is not use of Node's generic `generateKeyPair` API. Entropy comes from `randomBytes(32)`; WireGuard scalar clamping is applied explicitly; OpenSSL performs the X25519 public-key derivation.

## Evidence and compatibility

- Node's `createPrivateKey` accepts DER PKCS#8 private keys and `createPublicKey` exports DER SPKI public keys.
- OpenSSL's X25519 implementation follows RFC 7748.
- WireGuard tools generate a 32-byte random key and clamp it with `secret[0] &= 248`, `secret[31] = (secret[31] & 127) | 64` before base64 encoding.
- The Linux WireGuard implementation also clamps the private key before deriving the public key.
- A local Node.js 22 runtime check using the RFC 7748 Alice private-key vector derived the exact expected public key `8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a`.

References:
- https://nodejs.org/api/crypto.html#cryptocreateprivatekeykey
- https://nodejs.org/api/crypto.html#cryptocreatepublickeykey
- https://www.rfc-editor.org/rfc/rfc7748
- https://git.zx2c4.com/wireguard-tools/tree/src/genkey.c
- https://git.zx2c4.com/wireguard-tools/tree/src/curve25519.h
- https://git.zx2c4.com/linux-dev/tree/drivers/net/wireguard/noise.c

## Implementation contract

The host-agent adapter must:
- obtain exactly 32 bytes from `node:crypto.randomBytes`;
- apply WireGuard scalar clamping before persistence;
- derive the public key through OpenSSL X25519 using fixed DER prefixes;
- validate the exported SPKI structure and extract exactly 32 public bytes;
- compare a fixed RFC 7748 vector with the expected public key;
- encode keys only at the eventual WireGuard config boundary using canonical standard base64;
- never log, serialize, return through HTTP, or persist the private key outside the credential-store boundary;
- clear mutable private and temporary DER buffers on all exits, while documenting that native OpenSSL copies and runtime GC prevent a hard zeroization guarantee.

No shell command, child process, user-supplied executable, generic key-pair generation, hand-written curve arithmetic, WebCrypto PKCS8/SPKI wrapper, or third-party curve dependency is required.

## Required tests

1. RFC 7748 Alice private/public known-answer vector.
2. Generated keys are exactly 32 bytes, clamped exactly as WireGuard tools, and produce a 32-byte public key.
3. Two generations use independent CSPRNG requests.
4. Invalid CSPRNG output and provider errors fail closed without returning key material.
5. The mutable private buffer is cleared if public-key derivation fails.
6. DER export format/prefix/length is checked before extracting public bytes.
7. No private-key value appears in errors, logs, API responses, task records, receipts, MongoDB, or telemetry.
8. No HTTP endpoint or host network mutation is added by the key provider.

## Current capability boundary

WG-1 profile validation and WG-2 security/storage requirements are documented separately. The key provider is an internal host-agent primitive only. It does not expose a route, persist credentials, create a profile, configure NetworkManager, or activate a tunnel. Credential storage remains a separate change with its own filesystem and service-permission review.
