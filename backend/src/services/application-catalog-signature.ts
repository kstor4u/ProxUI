import { createPublicKey, verify as verifySignature } from 'node:crypto'

export type ApplicationCatalogSignature = {
  keyId: string
  signature: string
  signedAt: string
}
export type ApplicationCatalogSignatureResult = {
  trustState: 'trusted' | 'rejected' | 'unverified'
  reason: 'verified' | 'missing_signature' | 'unknown_key' | 'expired' | 'future_signature' | 'invalid_signature'
  keyId?: string
}

function canonicalPayload(input: { schemaVersion: 1; appId: string; version: string; definitionDigest: string }) {
  return JSON.stringify({
    schemaVersion: input.schemaVersion,
    appId: input.appId,
    version: input.version,
    definitionDigest: input.definitionDigest,
  })
}

/** Verify an Ed25519 catalog signature against a server-configured trust keyring. */
export function verifyApplicationCatalogSignature(input: {
  entry: { schemaVersion: 1; appId: string; version: string; definitionDigest: string }
  signature?: ApplicationCatalogSignature
  trustedKeys: Record<string, string>
  now?: Date
  maxAgeSeconds?: number
}): ApplicationCatalogSignatureResult {
  const signature = input.signature
  if (!signature) return { trustState: 'unverified', reason: 'missing_signature' }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(signature.keyId)
    || !/^[a-f0-9]{64}$/.test(input.entry.definitionDigest)
    || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(input.entry.appId)
    || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(input.entry.version)) {
    return { trustState: 'rejected', reason: 'invalid_signature', keyId: signature.keyId }
  }
  const now = input.now ?? new Date()
  const signedAt = Date.parse(signature.signedAt)
  const maxAgeSeconds = input.maxAgeSeconds ?? 2592000
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 300 || maxAgeSeconds > 31536000) {
    throw new Error('Invalid catalog signature verification policy')
  }
  if (signature.signedAt.length > 64 || !Number.isFinite(signedAt)) return { trustState: 'rejected', reason: 'invalid_signature', keyId: signature.keyId }
  if (signedAt > now.getTime()) return { trustState: 'unverified', reason: 'future_signature', keyId: signature.keyId }
  if (now.getTime() - signedAt > maxAgeSeconds * 1000) return { trustState: 'unverified', reason: 'expired', keyId: signature.keyId }

  const publicKeyPem = input.trustedKeys[signature.keyId]
  if (!publicKeyPem) return { trustState: 'unverified', reason: 'unknown_key', keyId: signature.keyId }
  let publicKey
  try {
    publicKey = createPublicKey(publicKeyPem)
  } catch {
    throw new Error('Configured catalog trust key is invalid')
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Configured catalog trust key must be Ed25519')

  let bytes: Buffer
  try {
    if (signature.signature.length !== 88) return { trustState: 'rejected', reason: 'invalid_signature', keyId: signature.keyId }
    bytes = Buffer.from(signature.signature, 'base64')
    if (!signature.signature || bytes.length !== 64 || bytes.toString('base64') !== signature.signature) {
      return { trustState: 'rejected', reason: 'invalid_signature', keyId: signature.keyId }
    }
  } catch {
    return { trustState: 'rejected', reason: 'invalid_signature', keyId: signature.keyId }
  }
  const valid = verifySignature(null, Buffer.from(canonicalPayload(input.entry), 'utf8'), publicKey, bytes)
  return valid
    ? { trustState: 'trusted', reason: 'verified', keyId: signature.keyId }
    : { trustState: 'rejected', reason: 'invalid_signature', keyId: signature.keyId }
}
