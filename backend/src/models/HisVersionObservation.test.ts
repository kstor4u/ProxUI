import { describe, expect, it } from 'vitest'
import { HisVersionObservation } from './HisVersionObservation.js'

const valid = {
  ownerId: '507f1f77bcf86cd799439011',
  serviceId: 'docker',
  sourceKind: 'github-release',
  sourceId: 'acme/docker',
  status: 'ok',
  value: '2.0.0',
  observedAt: new Date('2026-12-22T12:00:00.000Z'),
  maxAgeSeconds: 3600,
  evidenceDigest: 'a'.repeat(64),
}

describe('HisVersionObservation model', () => {
  it('accepts a bounded successful version observation', async () => {
    await expect(new HisVersionObservation(valid).validate()).resolves.toBeUndefined()
  })

  it('rejects invalid statuses, digests and freshness bounds', async () => {
    await expect(new HisVersionObservation({ ...valid, status: 'success', evidenceDigest: 'bad' }).validate()).rejects.toThrow()
    await expect(new HisVersionObservation({ ...valid, maxAgeSeconds: 1 }).validate()).rejects.toThrow()
  })

  it('isolates observations by owner and exact source identity', () => {
    const indexes = HisVersionObservation.schema.indexes() as Array<[Record<string, number>, { unique?: boolean }]>
    expect(indexes.some(([fields, options]) =>
      fields.ownerId === 1 && fields.serviceId === 1 && fields.sourceKind === 1 && fields.sourceId === 1 && options.unique === true,
    )).toBe(true)
  })
})
