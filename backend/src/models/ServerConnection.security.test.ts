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

  it('redacts encrypted token components from JSON and object serialization even when selected', () => {
    const document = new ServerConnection({
      ownerId: '507f1f77bcf86cd799439011', name: 'PVE', baseUrl: 'https://192.0.2.10:8006',
      username: 'proxui@pve', tokenId: 'proxui-token', encryptedTokenSecret: 'ciphertext-secret',
      encryptionIv: 'iv-secret', encryptionAuthTag: 'tag-secret',
    })
    for (const serialized of [document.toJSON(), document.toObject()]) {
      expect(serialized).not.toHaveProperty('encryptedTokenSecret')
      expect(serialized).not.toHaveProperty('encryptionIv')
      expect(serialized).not.toHaveProperty('encryptionAuthTag')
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
