import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyApplicationCatalogSignature } from './application-catalog-signature.js'

const now = new Date('2026-12-22T12:00:00.000Z')
const entry = { schemaVersion: 1 as const, appId: 'paperless-ngx', version: '2.14.7', definitionDigest: 'a'.repeat(64) }

function signed() {
  const pair = generateKeyPairSync('ed25519')
  const payload = JSON.stringify(entry)
  const signature = sign(null, Buffer.from(payload), pair.privateKey).toString('base64')
  return {
    keys: { release: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    signature: { keyId: 'release', signature, signedAt: now.toISOString() },
  }
}

describe('application catalog signature verification', () => {
  it('trusts only a valid Ed25519 signature from a configured key', () => {
    const value = signed()
    expect(verifyApplicationCatalogSignature({ entry, signature: value.signature, trustedKeys: value.keys, now }))
      .toEqual({ trustState: 'trusted', reason: 'verified', keyId: 'release' })
  })

  it('keeps missing and unknown signatures unverified', () => {
    expect(verifyApplicationCatalogSignature({ entry, trustedKeys: {}, now }))
      .toMatchObject({ trustState: 'unverified', reason: 'missing_signature' })
    const value = signed()
    expect(verifyApplicationCatalogSignature({ entry, signature: value.signature, trustedKeys: {}, now }))
      .toMatchObject({ trustState: 'unverified', reason: 'unknown_key' })
  })

  it('rejects prerelease versions that the catalog resolver cannot order', () => {
    const value = signed()
    expect(verifyApplicationCatalogSignature({
      entry: { ...entry, version: '2.14.7-alpha.1' },
      signature: value.signature,
      trustedKeys: value.keys,
      now,
    })).toMatchObject({ trustState: 'rejected', reason: 'invalid_signature' })
  })


  it('rejects altered payloads and malformed signature encodings', () => {
    const value = signed()
    expect(verifyApplicationCatalogSignature({
      entry: { ...entry, version: '2.14.8' }, signature: value.signature, trustedKeys: value.keys, now,
    })).toMatchObject({ trustState: 'rejected', reason: 'invalid_signature' })
    expect(verifyApplicationCatalogSignature({
      entry, signature: { ...value.signature, signature: 'not-base64' }, trustedKeys: value.keys, now,
    })).toMatchObject({ trustState: 'rejected', reason: 'invalid_signature' })
  })

  it('does not trust expired or future signatures', () => {
    const value = signed()
    expect(verifyApplicationCatalogSignature({
      entry, signature: { ...value.signature, signedAt: '2026-10-01T00:00:00.000Z' }, trustedKeys: value.keys, now,
    })).toMatchObject({ trustState: 'unverified', reason: 'expired' })
    expect(verifyApplicationCatalogSignature({
      entry, signature: { ...value.signature, signedAt: '2026-12-23T00:00:00.000Z' }, trustedKeys: value.keys, now,
    })).toMatchObject({ trustState: 'unverified', reason: 'future_signature' })
  })

  it('fails closed when the configured trust key is invalid or not Ed25519', () => {
    expect(() => verifyApplicationCatalogSignature({
      entry, signature: { keyId: 'broken', signature: 'A'.repeat(88), signedAt: now.toISOString() },
      trustedKeys: { broken: 'not a pem' }, now,
    })).toThrow()
  })
})
