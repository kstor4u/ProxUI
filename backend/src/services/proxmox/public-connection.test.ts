import { describe, expect, it } from 'vitest'
import { toPublicServerConnection } from './public-connection.js'

describe('public Proxmox connection DTO', () => {
  it('returns only explicitly approved connection metadata', () => {
    const source = {
      _id: 'server-1',
      name: 'Production PVE',
      baseUrl: 'https://192.0.2.10:8006',
      username: 'proxui@pve',
      tokenId: 'proxui-token',
      encryptedTokenSecret: 'ciphertext-must-not-leak',
      encryptionIv: 'iv-must-not-leak',
      encryptionAuthTag: 'tag-must-not-leak',
      ownerId: 'owner-1',
      lastCheckedAt: new Date('2026-12-23T00:00:00Z'),
      lastStatus: 'online' as const,
      createdAt: new Date('2026-12-22T00:00:00Z'),
    }

    const result = toPublicServerConnection(source)
    expect(result).toEqual({
      id: 'server-1',
      name: 'Production PVE',
      baseUrl: 'https://192.0.2.10:8006',
      username: 'proxui@pve',
      tokenId: 'proxui-token',
      lastCheckedAt: source.lastCheckedAt,
      lastStatus: 'online',
      createdAt: source.createdAt,
    })
    expect(result).not.toHaveProperty('encryptedTokenSecret')
    expect(result).not.toHaveProperty('encryptionIv')
    expect(result).not.toHaveProperty('encryptionAuthTag')
    expect(result).not.toHaveProperty('ownerId')
  })
})
