import { beforeEach, describe, expect, it, vi } from 'vitest'

const { find, findOneAndUpdate } = vi.hoisted(() => ({ find: vi.fn(), findOneAndUpdate: vi.fn() }))
vi.mock('../../models/HisOperatorReview.js', () => ({
  HisOperatorReview: { find, findOneAndUpdate },
}))

import { acknowledgeHisOperatorFinding, hisOperatorReviewInputSchema, listHisOperatorReviews } from './operator-reviews.js'

const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const finding = {
  findingId: 'route-cert:app.example.com',
  severity: 'critical' as const,
  serviceId: 'docker',
  message: 'Certificat non couvrant pour une route.',
  detail: 'app.example.com',
  recommendation: 'Vérifier le SAN du certificat.',
}

describe('HIS operator review records', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('accepts only bounded, strict finding snapshots', () => {
    expect(hisOperatorReviewInputSchema.safeParse(finding).success).toBe(true)
    expect(hisOperatorReviewInputSchema.safeParse({ ...finding, findingId: 'backup-empty:docker:server|node|qemu|103' }).success).toBe(true)
    expect(hisOperatorReviewInputSchema.safeParse({ ...finding, unexpected: true }).success).toBe(false)
    expect(hisOperatorReviewInputSchema.safeParse({ ...finding, findingId: 'bad id with spaces' }).success).toBe(false)
    expect(hisOperatorReviewInputSchema.safeParse({ ...finding, message: 'x'.repeat(201) }).success).toBe(false)
  })

  it('lists reviews only for the authenticated owner', async () => {
    const rows = [{ findingId: finding.findingId }]
    const lean = vi.fn().mockResolvedValue(rows)
    const sort = vi.fn().mockReturnValue({ lean })
    const select = vi.fn().mockReturnValue({ sort })
    find.mockReturnValue({ select })
    await expect(listHisOperatorReviews(ownerId)).resolves.toBe(rows)
    expect(find).toHaveBeenCalledWith({ ownerId })
    expect(select).toHaveBeenCalledWith('findingId severity serviceId message detail recommendation reviewedAt')
    expect(sort).toHaveBeenCalledWith({ reviewedAt: -1 })
  })

  it('upserts an acknowledgement scoped to owner and finding', async () => {
    const row = { ...finding, ownerId, reviewedAt: new Date() }
    const lean = vi.fn().mockResolvedValue(row)
    const select = vi.fn().mockReturnValue({ lean })
    findOneAndUpdate.mockReturnValue({ select })
    await expect(acknowledgeHisOperatorFinding({ ownerId, actorId, finding })).resolves.toBe(row)
    expect(select).toHaveBeenCalledWith('findingId severity serviceId message detail recommendation reviewedAt')
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { ownerId, findingId: finding.findingId },
      expect.objectContaining({ $set: expect.objectContaining({ ownerId, actorId, findingId: finding.findingId }) }),
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    )
  })

  it('retries an acknowledgement update after a concurrent unique-index insert', async () => {
    const row = { ...finding, ownerId, actorId }
    findOneAndUpdate
      .mockReturnValueOnce({ select: () => ({ lean: () => Promise.reject({ code: 11000 }) }) })
      .mockReturnValueOnce({ select: () => ({ lean: () => Promise.resolve(row) }) })
    await expect(acknowledgeHisOperatorFinding({ ownerId, actorId, finding })).resolves.toBe(row)
    expect(findOneAndUpdate).toHaveBeenCalledTimes(2)
    expect(findOneAndUpdate).toHaveBeenLastCalledWith(
      { ownerId, findingId: finding.findingId },
      expect.objectContaining({ $set: expect.objectContaining({ actorId }) }),
      { new: true, runValidators: true },
    )
  })

  it('rejects invalid identities and malformed snapshots before database writes', async () => {
    await expect(acknowledgeHisOperatorFinding({ ownerId: 'invalid', actorId, finding })).rejects.toThrow('Invalid operator review identity')
    await expect(acknowledgeHisOperatorFinding({ ownerId, actorId, finding: { ...finding, extra: true } })).rejects.toThrow('Invalid operator finding')
    expect(findOneAndUpdate).not.toHaveBeenCalled()
  })
})
