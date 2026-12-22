import { describe, expect, it } from 'vitest'
import { buildHisAttentionFingerprint, buildHisAttentionUpsert } from './hisAttentionEvents.js'

const observation = {
  source: 'proxmox' as const,
  category: 'storage',
  code: 'storage-capacity-high',
  severity: 'high' as const,
  target: { serverId: 'server-1', targetType: 'server' as const, targetId: 'server-1' },
  firstObservedAt: '2026-12-22T10:00:00.000Z',
  lastObservedAt: '2026-12-22T10:05:00.000Z',
  freshness: 'fresh' as const,
  coverage: 'complete' as const,
  state: 'active' as const,
  summary: 'Storage capacity is high',
  sourceRef: { kind: 'storage-observation', id: 'observation-2' },
}

describe('HIS attention event persistence', () => {
  it('creates a stable SHA-256 identity from source, code and exact target', () => {
    const digest = buildHisAttentionFingerprint(observation)
    expect(digest).toMatch(/^[a-f0-9]{64}$/)
    expect(buildHisAttentionFingerprint(observation)).toBe(digest)
    expect(buildHisAttentionFingerprint({ ...observation, target: { ...observation.target, serverId: 'server-2' } }))
      .not.toBe(digest)
  })

  it('builds an owner-scoped idempotent upsert with immutable initial provenance', () => {
    const operation = buildHisAttentionUpsert(
      '507f1f77bcf86cd799439011',
      observation,
      new Date('2026-12-22T10:06:00.000Z'),
      14,
    )
    expect(operation.filter).toMatchObject({
      ownerId: '507f1f77bcf86cd799439011',
      fingerprint: buildHisAttentionFingerprint(observation),
    })
    expect(operation.update.$setOnInsert).toMatchObject({
      firstObservedAt: new Date('2026-12-22T10:00:00.000Z'),
      sourceRef: observation.sourceRef,
      target: observation.target,
    })
    expect(operation.update.$set).toMatchObject({
      severityRank: 4,
      lastObservedAt: new Date('2026-12-22T10:05:00.000Z'),
      expiresAt: new Date('2027-01-05T10:05:00.000Z'),
    })
    expect(operation.options).toMatchObject({ upsert: true, new: true, runValidators: true })
  })

  it('rejects invalid retention and future or reversed observations', () => {
    expect(() => buildHisAttentionUpsert('owner', observation, new Date('2026-12-22T10:06:00.000Z'), 0)).toThrow()
    expect(() => buildHisAttentionUpsert('owner', observation, new Date('2026-12-22T10:06:00.000Z'), 366)).toThrow()
    expect(() => buildHisAttentionUpsert('owner', {
      ...observation, lastObservedAt: '2026-12-22T10:07:00.000Z',
    }, new Date('2026-12-22T10:06:00.000Z'))).toThrow()
    expect(() => buildHisAttentionUpsert('owner', {
      ...observation, firstObservedAt: '2026-12-22T10:06:00.000Z',
    }, new Date('2026-12-22T10:06:00.000Z'))).toThrow()
  })
})
