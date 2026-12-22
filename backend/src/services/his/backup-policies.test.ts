import { beforeEach, describe, expect, it, vi } from 'vitest'

const { find, findOneAndUpdate } = vi.hoisted(() => ({ find: vi.fn(), findOneAndUpdate: vi.fn() }))
vi.mock('../../models/HisBackupPolicy.js', () => ({
  HisBackupPolicy: { find, findOneAndUpdate },
}))

import { hisBackupPolicyInputSchema, listHisBackupPolicies, saveHisBackupPolicy } from './backup-policies.js'

const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const policy = { serviceId: 'docker', enabled: true, maxAgeDays: 5, minimumArchives: 4 }

describe('HIS backup policies', () => {
  beforeEach(() => vi.clearAllMocks())

  it('accepts only catalogue services and bounded strict policy values', () => {
    expect(hisBackupPolicyInputSchema.safeParse(policy).success).toBe(true)
    expect(hisBackupPolicyInputSchema.safeParse({ ...policy, serviceId: 'unknown-service' }).success).toBe(false)
    expect(hisBackupPolicyInputSchema.safeParse({ ...policy, maxAgeDays: 0 }).success).toBe(false)
    expect(hisBackupPolicyInputSchema.safeParse({ ...policy, maxAgeDays: 366 }).success).toBe(false)
    expect(hisBackupPolicyInputSchema.safeParse({ ...policy, minimumArchives: 101 }).success).toBe(false)
    expect(hisBackupPolicyInputSchema.safeParse({ ...policy, extra: true }).success).toBe(false)
  })

  it('lists only policies belonging to the owner', async () => {
    const rows = [{ serviceId: 'docker' }]
    const lean = vi.fn().mockResolvedValue(rows)
    const sort = vi.fn().mockReturnValue({ lean })
    const select = vi.fn().mockReturnValue({ sort })
    find.mockReturnValue({ select })
    await expect(listHisBackupPolicies(ownerId)).resolves.toBe(rows)
    expect(find).toHaveBeenCalledWith({ ownerId })
    expect(select).toHaveBeenCalledWith('serviceId enabled maxAgeDays minimumArchives updatedAt')
    expect(sort).toHaveBeenCalledWith({ serviceId: 1 })
  })

  it('upserts a policy for the owner and exact service', async () => {
    const row = { ...policy, ownerId }
    const lean = vi.fn().mockResolvedValue(row)
    const select = vi.fn().mockReturnValue({ lean })
    findOneAndUpdate.mockReturnValue({ select })
    await expect(saveHisBackupPolicy({ ownerId, actorId, policy })).resolves.toBe(row)
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { ownerId, serviceId: 'docker' },
      expect.objectContaining({ $set: expect.objectContaining({ ...policy, ownerId, actorId }) }),
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    )
  })

  it('recovers from concurrent unique-index upserts', async () => {
    const row = { ...policy, ownerId }
    findOneAndUpdate
      .mockReturnValueOnce({ select: () => ({ lean: () => Promise.reject({ code: 11000 }) }) })
      .mockReturnValueOnce({ select: () => ({ lean: () => Promise.resolve(row) }) })
    await expect(saveHisBackupPolicy({ ownerId, actorId, policy })).resolves.toBe(row)
    expect(findOneAndUpdate).toHaveBeenCalledTimes(2)
    expect(findOneAndUpdate).toHaveBeenLastCalledWith(
      { ownerId, serviceId: 'docker' },
      expect.objectContaining({ $set: expect.objectContaining({ actorId }) }),
      { new: true, runValidators: true },
    )
  })

  it('rejects invalid identities and malformed policy before database writes', async () => {
    await expect(saveHisBackupPolicy({ ownerId: 'invalid', actorId, policy })).rejects.toThrow('Invalid backup policy identity')
    await expect(saveHisBackupPolicy({ ownerId, actorId, policy: { ...policy, unexpected: true } })).rejects.toThrow('Invalid HIS backup policy')
    expect(findOneAndUpdate).not.toHaveBeenCalled()
  })
})
