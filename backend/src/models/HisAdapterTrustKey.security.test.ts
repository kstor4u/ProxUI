import { describe, expect, it } from 'vitest'
import { HisAdapterTrustKey } from './HisAdapterTrustKey.js'

describe('HIS adapter trust key schema security', () => {
  it('keeps stored PEM material out of default document projections', () => {
    expect(HisAdapterTrustKey.schema.path('publicKeyPem').options).toMatchObject({ required: true, immutable: true, select: false })
  })
  it('binds key identity and ownership immutably', () => {
    for (const field of ['ownerId', 'keyId', 'instanceId']) expect(HisAdapterTrustKey.schema.path(field).options).toMatchObject({ required: true, immutable: true })
  })
  it('enforces owner-scoped key identity and one active key per instance', () => {
    const indexes = HisAdapterTrustKey.schema.indexes()
    expect(indexes.some(([fields, options]) => fields.ownerId === 1 && fields.keyId === 1 && options.unique === true)).toBe(true)
    expect(indexes.some(([fields, options]) => fields.ownerId === 1 && fields.instanceId === 1 && fields.status === 1 && options.unique === true)).toBe(true)
  })
})
