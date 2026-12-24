import { describe, expect, it } from 'vitest'
import { ApplicationSecret } from './ApplicationSecret.js'

describe('ApplicationSecret schema security invariants', () => {
  it('requires an immutable owner and immutable opaque reference', () => {
    expect(ApplicationSecret.schema.path('ownerId').options).toMatchObject({ required: true, immutable: true })
    expect(ApplicationSecret.schema.path('secretRef').options).toMatchObject({ required: true, immutable: true })
  })

  it('excludes every encrypted component from default queries and serialization', () => {
    for (const field of ['ciphertext', 'iv', 'authTag']) {
      expect(ApplicationSecret.schema.path(field).options.select).toBe(false)
    }
  })

  it('redacts encrypted components from JSON and object serialization even when selected', () => {
    const document = new ApplicationSecret({
      ownerId: '507f1f77bcf86cd799439011', secretRef: '00000000-0000-4000-8000-000000000001',
      name: 'database', ciphertext: 'ciphertext-secret', iv: 'iv-secret', authTag: 'tag-secret',
    })
    for (const serialized of [document.toJSON(), document.toObject()]) {
      expect(serialized).not.toHaveProperty('ciphertext')
      expect(serialized).not.toHaveProperty('iv')
      expect(serialized).not.toHaveProperty('authTag')
    }
  })

  it('enforces unique secret references per owner at the database boundary', () => {
    const index = ApplicationSecret.schema.indexes().find(([fields]) =>
      fields.ownerId === 1 && fields.secretRef === 1,
    )
    expect(index).toBeDefined()
    expect(index?.[1]).toMatchObject({ unique: true })
  })

  it('indexes owner-scoped metadata without exposing ciphertext in the index', () => {
    const index = ApplicationSecret.schema.indexes().find(([fields]) =>
      fields.ownerId === 1 && fields.name === 1 && fields.updatedAt === -1,
    )
    expect(index).toBeDefined()
    expect(Object.keys(index?.[0] ?? {})).not.toContain('ciphertext')
  })
})
