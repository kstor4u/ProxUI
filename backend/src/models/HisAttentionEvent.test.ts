import { describe, expect, it } from 'vitest'
import { HisAttentionEvent } from './HisAttentionEvent.js'

const valid = {
  ownerId: '507f1f77bcf86cd799439011',
  schemaVersion: 1,
  fingerprint: 'a'.repeat(64),
  source: 'proxmox',
  category: 'storage',
  code: 'storage-capacity-high',
  severity: 'high',
  severityRank: 4,
  target: { serverId: 'server-1', targetType: 'server', targetId: 'server-1' },
  firstObservedAt: new Date('2026-12-22T10:00:00.000Z'),
  lastObservedAt: new Date('2026-12-22T10:05:00.000Z'),
  freshness: 'fresh',
  coverage: 'complete',
  state: 'active',
  summary: 'Storage capacity is high',
  sourceRef: { kind: 'storage-observation', id: 'observation-1' },
  expiresAt: new Date('2027-01-21T10:05:00.000Z'),
}

describe('HisAttentionEvent model', () => {
  it('accepts a bounded, owner-scoped event with exact target and provenance', async () => {
    const doc = new HisAttentionEvent(valid)
    await expect(doc.validate()).resolves.toBeUndefined()
    expect(doc.ownerId.toString()).toBe(valid.ownerId)
  })

  it('rejects invalid fingerprints and unsupported states', async () => {
    const doc = new HisAttentionEvent({ ...valid, fingerprint: 'not-a-digest', state: 'executed' })
    await expect(doc.validate()).rejects.toThrow()
  })

  it('requires an owner, exact target and expiration for bounded retention', async () => {
    const { ownerId: _ownerId, ...withoutOwner } = valid
    const doc = new HisAttentionEvent({ ...withoutOwner, target: { serverId: '', targetType: 'vm', targetId: '' } })
    await expect(doc.validate()).rejects.toThrow()
  })

  it('defines owner-scoped uniqueness and bounded-retention indexes', () => {
    const indexes = HisAttentionEvent.schema.indexes() as Array<[Record<string, number>, { unique?: boolean; expireAfterSeconds?: number }]>
    expect(indexes.some(([fields, options]) => fields.ownerId === 1 && fields.fingerprint === 1 && options.unique === true)).toBe(true)
    expect(indexes.some(([fields, options]) => fields.expiresAt === 1 && options.expireAfterSeconds === 0)).toBe(true)
  })
})
