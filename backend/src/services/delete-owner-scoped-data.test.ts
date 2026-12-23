import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteOwnerScopedData } from './delete-owner-scoped-data.js'

const ownerId = '507f1f77bcf86cd799439011'

describe('owner-scoped data erasure', () => {
  beforeEach(() => vi.clearAllMocks())

  it('runs every owner-data purge and reports the number of collections processed', async () => {
    const operations = Array.from({ length: 25 }, () => vi.fn().mockResolvedValue({ deletedCount: 1 }))
    await expect(deleteOwnerScopedData(ownerId, operations)).resolves.toEqual({ collectionsProcessed: 25 })
    for (const operation of operations) expect(operation).toHaveBeenCalledOnce()
  })

  it('rejects invalid owners before starting any deletion', async () => {
    const operation = vi.fn().mockResolvedValue(undefined)
    await expect(deleteOwnerScopedData('not-an-object-id', [operation])).rejects.toThrow('Invalid owner for data erasure')
    expect(operation).not.toHaveBeenCalled()
  })

  it('propagates a failed purge so account deletion cannot continue', async () => {
    const failure = new Error('database unavailable')
    const operations = [vi.fn().mockResolvedValue(undefined), vi.fn().mockRejectedValue(failure)]
    await expect(deleteOwnerScopedData(ownerId, operations)).rejects.toBe(failure)
    expect(operations[0]).toHaveBeenCalledOnce()
    expect(operations[1]).toHaveBeenCalledOnce()
  })
})
