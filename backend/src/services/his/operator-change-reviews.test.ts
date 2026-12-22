import { beforeEach, describe, expect, it, vi } from 'vitest'

const { find, findOneAndUpdate, findLatestObservation } = vi.hoisted(() => ({ find: vi.fn(), findOneAndUpdate: vi.fn(), findLatestObservation: vi.fn() }))
vi.mock('../../models/HisOperatorChangeReview.js', () => ({
  HisOperatorChangeReview: { find, findOneAndUpdate },
}))
vi.mock('../../models/HisStatusObservation.js', () => ({
  HisStatusObservation: { findOne: findLatestObservation },
}))

import { hisOperatorChangeReviewInputSchema, listHisOperatorChangeReviews, saveHisOperatorChangeReview } from './operator-change-reviews.js'

const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const review = {
  previewId: 'change-preview:route-dns:missing.example.com',
  findingId: 'route-dns:missing.example.com',
  serviceId: 'swag',
  kind: 'dns-record-review' as const,
  decision: 'accepted_for_planning' as const,
  evidence: 'missing.example.com',
  sourceJobId: '11111111-1111-4111-8111-111111111111',
}

describe('HIS operator change review records', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findLatestObservation.mockReturnValue({ sort: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ jobId: review.sourceJobId, observedAt: new Date(), routeSnapshotDigest: 'a'.repeat(64) }) })
  })

  it('accepts only bounded strict preview decisions', () => {
    expect(hisOperatorChangeReviewInputSchema.safeParse(review).success).toBe(true)
    expect(hisOperatorChangeReviewInputSchema.safeParse({ ...review, decision: 'execute_now' }).success).toBe(false)
    expect(hisOperatorChangeReviewInputSchema.safeParse({ ...review, kind: 'shell' }).success).toBe(false)
    expect(hisOperatorChangeReviewInputSchema.safeParse({ ...review, extra: true }).success).toBe(false)
    expect(hisOperatorChangeReviewInputSchema.safeParse({ ...review, evidence: 'x'.repeat(257) }).success).toBe(false)
  })

  it('lists decisions scoped to the authenticated owner', async () => {
    const rows = [{ previewId: review.previewId }]
    const lean = vi.fn().mockResolvedValue(rows)
    const sort = vi.fn().mockReturnValue({ lean })
    const select = vi.fn().mockReturnValue({ sort })
    find.mockReturnValue({ select })
    await expect(listHisOperatorChangeReviews(ownerId)).resolves.toBe(rows)
    expect(find).toHaveBeenCalledWith({ ownerId })
    expect(select).toHaveBeenCalledWith('previewId findingId serviceId kind decision evidence sourceJobId routeSnapshotDigest reviewedAt')
    expect(sort).toHaveBeenCalledWith({ reviewedAt: -1 })
  })

  it('upserts a decision scoped to owner and preview identity', async () => {
    const row = { ...review, ownerId, actorId }
    const lean = vi.fn().mockResolvedValue(row)
    const select = vi.fn().mockReturnValue({ lean })
    findOneAndUpdate.mockReturnValue({ select })
    await expect(saveHisOperatorChangeReview({ ownerId, actorId, review })).resolves.toBe(row)
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { ownerId, previewId: review.previewId },
      expect.objectContaining({ $set: expect.objectContaining({ ownerId, actorId, previewId: review.previewId, sourceJobId: review.sourceJobId, routeSnapshotDigest: 'a'.repeat(64) }) }),
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    )
  })

  it('rejects a preview when a newer SWAG observation superseded its source job', async () => {
    findLatestObservation.mockReturnValue({ sort: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({
      jobId: '22222222-2222-4222-8222-222222222222', observedAt: new Date(), routeSnapshotDigest: 'b'.repeat(64),
    }) })
    await expect(saveHisOperatorChangeReview({ ownerId, actorId, review }))
      .rejects.toThrow('The SWAG observation changed since this preview or is missing/stale; refresh the preview before review')
    expect(findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('refuses to record a review without a fresh SWAG snapshot', async () => {
    findLatestObservation.mockReturnValue({ sort: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({
      jobId: review.sourceJobId, observedAt: new Date(Date.now() - 5 * 60 * 1000 - 1), routeSnapshotDigest: 'a'.repeat(64),
    }) })
    await expect(saveHisOperatorChangeReview({ ownerId, actorId, review }))
      .rejects.toThrow('The SWAG observation changed since this preview or is missing/stale; refresh the preview before review')
    expect(findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('retries a concurrent unique-index upsert and rejects malformed identities', async () => {
    const row = { ...review, ownerId, actorId }
    findOneAndUpdate
      .mockReturnValueOnce({ select: () => ({ lean: () => Promise.reject({ code: 11000 }) }) })
      .mockReturnValueOnce({ select: () => ({ lean: () => Promise.resolve(row) }) })
    await expect(saveHisOperatorChangeReview({ ownerId, actorId, review })).resolves.toBe(row)
    await expect(saveHisOperatorChangeReview({ ownerId: 'invalid', actorId, review })).rejects.toThrow('Invalid operator change review identity')
    await expect(saveHisOperatorChangeReview({ ownerId, actorId, review: { ...review, unexpected: true } })).rejects.toThrow('Invalid operator change review')
  })
})
