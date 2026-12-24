import { generateKeyPairSync, sign } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { find, countDocuments, distinct, create, findOne, findOneAndUpdate } = vi.hoisted(() => ({
  find: vi.fn(), countDocuments: vi.fn(), distinct: vi.fn(), create: vi.fn(), findOne: vi.fn(), findOneAndUpdate: vi.fn(),
}))
vi.mock('../models/ApplicationCatalogEntry.js', () => ({
  ApplicationCatalogEntry: { find, countDocuments, distinct, create, findOne, findOneAndUpdate },
}))

import { createApplicationCatalogEntry, listApplicationCatalogEntries, verifyAndStoreApplicationCatalogSignature } from './application-catalog-repository.js'

const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const entry = {
  schemaVersion: 1,
  appId: 'paperless-ngx',
  version: '2.14.7',
  displayName: 'Paperless-ngx',
  publisher: 'Paperless Project',
  license: 'GPL-3.0',
  categories: ['documents'],
  architectures: ['amd64'],
  guestTypes: ['lxc'],
  resources: { minimum: { vcpu: 1, memoryMiB: 512, diskGiB: 10 }, recommended: { vcpu: 2, memoryMiB: 2048, diskGiB: 40 } },
  dependencies: [],
  documentationUrl: 'https://docs.paperless-ngx.com/',
  source: { kind: 'github-release', locator: 'paperless-ngx/paperless-ngx', digest: 'a'.repeat(64) },
}

function query(value: unknown) {
  return {
    select: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(value),
  }
}

describe('application catalog repository', () => {
  beforeEach(() => vi.clearAllMocks())

  it('scopes every list query to the authenticated owner and bounds pagination', async () => {
    const rows = [{ appId: 'paperless-ngx' }]
    find.mockReturnValue(query(rows))
    countDocuments.mockResolvedValue(1)
    distinct.mockResolvedValue(['media', 'documents', 'media'])
    await expect(listApplicationCatalogEntries(ownerId, { q: 'paper', category: 'documents', trustState: 'unverified', limit: 20, offset: 0 }))
      .resolves.toMatchObject({ entries: rows, total: 1, categories: ['documents', 'media'] })
    const filter = find.mock.calls[0][0]
    expect(filter.ownerId).toBe(ownerId)
    expect(filter.categories).toBe('documents')
    expect(filter.trustState).toBe('unverified')
    expect(filter.$or).toHaveLength(3)
    expect(countDocuments).toHaveBeenCalledWith(filter)
    expect(distinct).toHaveBeenCalledWith('categories', { ownerId })
  })

  it('creates only unverified, non-executable entries with creator provenance', async () => {
    create.mockImplementation(async (value) => value)
    const result = await createApplicationCatalogEntry(ownerId, actorId, entry)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, createdBy: actorId, trustState: 'unverified', executionAvailable: false,
    }))
    expect(result.executionAvailable).toBe(false)
  })


  it('stores the signature result only against the exact owner and immutable definition digest', async () => {
    const pair = generateKeyPairSync('ed25519')
    const entry = { schemaVersion: 1, appId: 'paperless-ngx', version: '2.14.7', definitionDigest: 'a'.repeat(64) }
    const signature = sign(null, Buffer.from(JSON.stringify(entry)), pair.privateKey).toString('base64')
    const currentQuery = query(entry)
    findOne.mockReturnValue(currentQuery)
    const updated = { ...entry, trustState: 'trusted' }
    const updateQuery = query(updated)
    findOneAndUpdate.mockReturnValue(updateQuery)
    const result = await verifyAndStoreApplicationCatalogSignature({
      ownerId, appId: entry.appId, version: entry.version,
      signature: { keyId: 'release', signature, signedAt: '2026-12-22T12:00:00.000Z' },
      trustedKeys: { release: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
      now: new Date('2026-12-22T12:01:00.000Z'),
    })
    expect(result.verification.trustState).toBe('trusted')
    expect(findOne.mock.calls[0][0]).toEqual({ ownerId, appId: entry.appId, version: entry.version })
    expect(findOneAndUpdate.mock.calls[0][0]).toEqual({
      ownerId, appId: entry.appId, version: entry.version, definitionDigest: entry.definitionDigest,
    })
    expect(findOneAndUpdate.mock.calls[0][1].$set.trustState).toBe('trusted')
  })

  it('rejects invalid owner or actor identities before persistence', async () => {
    await expect(listApplicationCatalogEntries('invalid', { limit: 10, offset: 0 })).rejects.toThrow()
    await expect(createApplicationCatalogEntry(ownerId, 'invalid', entry)).rejects.toThrow()
    expect(create).not.toHaveBeenCalled()
  })
})
