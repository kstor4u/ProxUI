import { describe, expect, it } from 'vitest'
import { HisVersionSourcePolicy } from './HisVersionSourcePolicy.js'

const valid = {
  ownerId: '507f1f77bcf86cd799439011',
  serviceId: 'docker',
  sourceKind: 'oci-registry',
  sourceId: 'ghcr.io/acme/docker',
  enabled: false,
  maxAgeSeconds: 86400,
  actorId: '507f1f77bcf86cd799439012',
}

describe('HisVersionSourcePolicy model', () => {
  it('accepts a disabled-by-default allowlisted source declaration', async () => {
    const doc = new HisVersionSourcePolicy(valid)
    await expect(doc.validate()).resolves.toBeUndefined()
    expect(doc.enabled).toBe(false)
  })

  it('rejects unsupported source kinds and unsafe freshness windows', async () => {
    const doc = new HisVersionSourcePolicy({ ...valid, sourceKind: 'arbitrary-url', maxAgeSeconds: 1 })
    await expect(doc.validate()).rejects.toThrow()
  })

  it('indexes policies by owner and exact service/source identity', () => {
    const indexes = HisVersionSourcePolicy.schema.indexes() as Array<[Record<string, number>, { unique?: boolean }]>
    expect(indexes.some(([fields, options]) =>
      fields.ownerId === 1 && fields.serviceId === 1 && fields.sourceKind === 1 && fields.sourceId === 1 && options.unique === true,
    )).toBe(true)
  })
})
