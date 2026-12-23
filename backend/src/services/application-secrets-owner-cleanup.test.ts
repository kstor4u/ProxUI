import { beforeEach, describe, expect, it, vi } from 'vitest'

const { deleteMany } = vi.hoisted(() => ({ deleteMany: vi.fn() }))
vi.mock('../models/ApplicationSecret.js', () => ({ ApplicationSecret: { deleteMany } }))
vi.mock('./security/crypto.js', () => ({ encryptSecret: vi.fn(), decryptSecret: vi.fn() }))

import { deleteApplicationSecretsForOwner } from './application-secrets.js'

const ownerId = '507f1f77bcf86cd799439011'

describe('application secret account cleanup', () => {
  beforeEach(() => vi.clearAllMocks())

  it('deletes only credentials belonging to the deleted owner', async () => {
    deleteMany.mockResolvedValue({ acknowledged: true, deletedCount: 2 })
    await expect(deleteApplicationSecretsForOwner(ownerId)).resolves.toBe(2)
    expect(deleteMany).toHaveBeenCalledOnce()
    expect(deleteMany).toHaveBeenCalledWith({ ownerId })
  })

  it('rejects invalid owners without issuing a database deletion', async () => {
    await expect(deleteApplicationSecretsForOwner('invalid')).rejects.toThrow('Invalid secret owner')
    expect(deleteMany).not.toHaveBeenCalled()
  })
})
