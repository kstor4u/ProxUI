import { beforeEach, describe, expect, it, vi } from 'vitest'

const { find, findOne, create, deleteOne } = vi.hoisted(() => ({
  find: vi.fn(), findOne: vi.fn(), create: vi.fn(), deleteOne: vi.fn(),
}))
vi.mock('../models/ApplicationCatalogFavorite.js', () => ({
  ApplicationCatalogFavorite: { find, create, deleteOne },
}))
vi.mock('../models/ApplicationCatalogEntry.js', () => ({
  ApplicationCatalogEntry: { findOne },
}))

import {
  addApplicationCatalogFavorite,
  listApplicationCatalogFavorites,
  removeApplicationCatalogFavorite,
} from './application-catalog-favorites.js'

const ownerId = '507f1f77bcf86cd799439011'
const otherOwnerId = '507f1f77bcf86cd799439012'
const appId = 'paperless-ngx'
const version = '2.14.7'

function query(value: unknown) {
  return { select: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(value) }
}

describe('application catalog favorites', () => {
  beforeEach(() => vi.clearAllMocks())

  it('lists only favorites belonging to the authenticated owner', async () => {
    const rows = [{ appId, version }]
    find.mockReturnValue(query(rows))
    await expect(listApplicationCatalogFavorites(ownerId)).resolves.toEqual(rows)
    expect(find).toHaveBeenCalledWith({ ownerId })
    expect(find.mock.results[0].value.select).toHaveBeenCalledWith('appId version createdAt')
  })

  it('adds an existing catalog entry and is idempotent on duplicate requests', async () => {
    findOne.mockReturnValue(query({ _id: 'entry-id' }))
    create.mockResolvedValue({})
    await expect(addApplicationCatalogFavorite(ownerId, appId, version)).resolves.toEqual({ appId, version })
    expect(findOne).toHaveBeenCalledWith({ ownerId, appId, version })
    expect(create).toHaveBeenCalledWith({ ownerId, appId, version })
    create.mockRejectedValueOnce({ code: 11000 })
    await expect(addApplicationCatalogFavorite(ownerId, appId, version)).resolves.toEqual({ appId, version })
  })

  it('does not add unknown or foreign-owner catalog entries', async () => {
    findOne.mockReturnValue(query(null))
    await expect(addApplicationCatalogFavorite(ownerId, appId, version)).rejects.toThrow('not found')
    await expect(addApplicationCatalogFavorite(otherOwnerId, appId, version)).rejects.toThrow('not found')
    expect(create).not.toHaveBeenCalled()
  })

  it('removes only the exact owner-scoped favorite', async () => {
    deleteOne.mockResolvedValue({ deletedCount: 1 })
    await expect(removeApplicationCatalogFavorite(ownerId, appId, version)).resolves.toBe(true)
    expect(deleteOne).toHaveBeenCalledWith({ ownerId, appId, version })
  })

  it('rejects invalid identities and malformed app versions before database access', async () => {
    await expect(listApplicationCatalogFavorites('bad')).rejects.toThrow()
    await expect(addApplicationCatalogFavorite(ownerId, '../paperless', version)).rejects.toThrow()
    await expect(addApplicationCatalogFavorite(ownerId, appId, '2.14')).rejects.toThrow()
    expect(find).not.toHaveBeenCalled()
    expect(findOne).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })
})
