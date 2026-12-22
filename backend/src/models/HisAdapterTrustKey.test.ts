import { describe, expect, it } from 'vitest'
import { HisAdapterTrustKey } from './HisAdapterTrustKey.js'

const valid = {
  ownerId: '507f1f77bcf86cd799439011',
  keyId: 'proxui-agent-a',
  instanceId: 'proxui-1',
  target: { serverId: '507f1f77bcf86cd799439012', guestType: 'lxc', guestId: 114, instanceId: 'proxui-1' },
  publicKeyPem: '-----BEGIN PUBLIC KEY-----\\n' + 'A'.repeat(96) + '\\n-----END PUBLIC KEY-----',
  fingerprint: 'a'.repeat(64),
  status: 'pending',
  createdBy: '507f1f77bcf86cd799439013',
}

describe('HisAdapterTrustKey model', () => {
  it('accepts pending owner-scoped Ed25519 key metadata', async () => {
    await expect(new HisAdapterTrustKey(valid).validate()).resolves.toBeUndefined()
  })

  it('rejects invalid key IDs, target types and fingerprints', async () => {
    await expect(new HisAdapterTrustKey({ ...valid, keyId: '../key' }).validate()).rejects.toThrow()
    await expect(new HisAdapterTrustKey({ ...valid, target: { ...valid.target, guestType: 'docker' } }).validate()).rejects.toThrow()
    await expect(new HisAdapterTrustKey({ ...valid, fingerprint: 'bad' }).validate()).rejects.toThrow()
  })

  it('enforces a single active key per owner and adapter instance', () => {
    const index = HisAdapterTrustKey.schema.indexes().find(([fields, options]) =>
      fields.ownerId === 1 && fields.instanceId === 1 && fields.status === 1
      && options.unique === true && (options.partialFilterExpression as { status?: string } | undefined)?.status === 'active',
    )
    expect(index).toBeDefined()
  })
})
