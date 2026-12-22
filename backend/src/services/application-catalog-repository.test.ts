import { beforeEach, describe, expect, it, vi } from 'vitest'

const { find, countDocuments, create } = vi.hoisted(() => ({
  find: vi.fn(), countDocuments: vi.fn(), create: vi.fn(),
}))
vi.mock('../models/ApplicationCatalogEntry.js', () => ({
  ApplicationCatalogEntry: { find, countDocuments, create },
}))

import { createApplicationCatalogEntry, listApplicationCatalogEntries } from './application-catalog-repository.js'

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
    await expect(listApplicationCatalogEntries(ownerId, { q: 'paper', category: 'documents', trustState: 'unverified', limit: 20, offset: 0 }))
      .resolves.toMatchObject({ entries: rows, total: 1 })
    const filter = find.mock.calls[0][0]
    expect(filter.ownerId).toBe(ownerId)
    expect(filter.categories).toBe('documents')
    expect(filter.trustState).toBe('unverified')
    expect(filter.$or).toHaveLength(3)
    expect(countDocuments).toHaveBeenCalledWith(filter)
  })

  it('creates only unverified, non-executable entries with creator provenance', async () => {
    create.mockImplementation(async (value) => value)
    const result = await createApplicationCatalogEntry(ownerId, actorId, entry)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, createdBy: actorId, trustState: 'unverified', executionAvailable: false,
    }))
    expect(result.executionAvailable).toBe(false)
  })

  it('rejects invalid owner or actor identities before persistence', async () => {
    await expect(listApplicationCatalogEntries('invalid', { limit: 10, offset: 0 })).rejects.toThrow()
    await expect(createApplicationCatalogEntry(ownerId, 'invalid', entry)).rejects.toThrow()
    expect(create).not.toHaveBeenCalled()
  })
})
