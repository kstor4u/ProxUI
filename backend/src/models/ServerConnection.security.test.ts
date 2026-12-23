import { describe, expect, it } from 'vitest'
import { ServerConnection } from './ServerConnection.js'

describe('ServerConnection credential schema security', () => {
  it('requires an owner for every stored Proxmox connection', () => {
    expect(ServerConnection.schema.path('ownerId').options.required).toBe(true)
  })

  it('excludes encrypted token material from default queries', () => {
    for (const field of ['encryptedTokenSecret', 'encryptionIv', 'encryptionAuthTag']) {
      expect(ServerConnection.schema.path(field).options).toMatchObject({ required: true, select: false })
    }
  })

  it('enforces unique server endpoints per owner', () => {
    const index = ServerConnection.schema.indexes().find(([fields]) =>
      fields.ownerId === 1 && fields.baseUrl === 1,
    )
    expect(index).toBeDefined()
    expect(index?.[1]).toMatchObject({ unique: true })
  })

  it('does not define credential material as a searchable index field', () => {
    for (const [fields] of ServerConnection.schema.indexes()) {
      expect(Object.keys(fields)).not.toContain('encryptedTokenSecret')
      expect(Object.keys(fields)).not.toContain('encryptionIv')
      expect(Object.keys(fields)).not.toContain('encryptionAuthTag')
    }
  })
})
