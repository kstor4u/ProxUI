import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findReview, findReviews, findOneAndUpdate, findOne, findDrafts, findLatestSwagObservation } = vi.hoisted(() => ({
  findReview: vi.fn(), findReviews: vi.fn(), findOneAndUpdate: vi.fn(), findOne: vi.fn(), findDrafts: vi.fn(), findLatestSwagObservation: vi.fn(),
}))
vi.mock('../../models/HisOperatorChangeReview.js', () => ({
  HisOperatorChangeReview: { findOne: findReview, find: findReviews },
}))
vi.mock('../../models/HisOperatorChangePlanDraft.js', () => ({
  HisOperatorChangePlanDraft: { find: findDrafts, findOneAndUpdate, findOne },
}))
vi.mock('../../models/HisStatusObservation.js', () => ({
  HisStatusObservation: { findOne: findLatestSwagObservation },
}))

import {
  createHisOperatorChangePlanDraft,
  decideHisOperatorChangePlanDraft,
  hisOperatorChangePlanDecisionSchema,
  hisOperatorChangePlanDraftInputSchema,
  listHisOperatorChangePlanDrafts,
} from './operator-change-plan-drafts.js'

const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const previewId = 'change-preview:route-dns:app.example.com'
const request = {
  idempotencyKey: 'dns-review-0001',
  proposal: { recordName: 'app.example.com', recordType: 'A', targetValue: '192.0.2.10', ttlSeconds: 300 },
}
const acceptedReview = {
  ownerId, previewId, findingId: 'route-dns:app.example.com', serviceId: 'swag',
  kind: 'dns-record-review', decision: 'accepted_for_planning', reviewedAt: new Date(), sourceJobId: '11111111-1111-4111-8111-111111111111', routeSnapshotDigest: 'a'.repeat(64),
}

function latestSwagObservation(value: unknown) {
  return { sort: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(value) }
}

function queryResult(value: unknown) {
  return { select: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(value) }
}

describe('HIS operator change plan drafts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({ jobId: acceptedReview.sourceJobId, observedAt: acceptedReview.reviewedAt, routeSnapshotDigest: 'a'.repeat(64) }))
    findReview.mockReturnValue({ lean: () => Promise.resolve(acceptedReview) })
    findOne.mockReturnValue({ lean: () => Promise.resolve({ _id: '507f1f77bcf86cd799439013', previewId, ownerId, status: 'draft', planDigest: 'a'.repeat(64), expiresAt: new Date(Date.now() + 60_000), sourceJobId: acceptedReview.sourceJobId, routeSnapshotDigest: acceptedReview.routeSnapshotDigest, sourceObservedAt: acceptedReview.reviewedAt, sourceReviewedAt: acceptedReview.reviewedAt }) })
  })

  it('validates idempotency keys and rejects unexpected request fields', () => {
    expect(hisOperatorChangePlanDraftInputSchema.safeParse(request).success).toBe(true)
    expect(hisOperatorChangePlanDraftInputSchema.safeParse({ ...request, extra: true }).success).toBe(false)
    expect(hisOperatorChangePlanDraftInputSchema.safeParse({ ...request, idempotencyKey: 'short' }).success).toBe(false)
  })

  it('creates a digest-bound DNS draft only after an accepted review', async () => {
    findReview.mockReturnValue({ lean: () => Promise.resolve(acceptedReview) })
    findOneAndUpdate.mockImplementation((_filter, update) => queryResult({ ...acceptedReview, ...request, ...update.$setOnInsert, executionAvailable: false }))
    const result = await createHisOperatorChangePlanDraft({ ownerId, actorId, previewId, request })
    expect(findReview).toHaveBeenCalledWith({ ownerId, previewId })
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { ownerId, previewId, idempotencyKey: request.idempotencyKey },
      expect.objectContaining({ $setOnInsert: expect.objectContaining({
        ownerId, actorId, executionAvailable: false, status: 'draft',
        sourceJobId: acceptedReview.sourceJobId, routeSnapshotDigest: acceptedReview.routeSnapshotDigest,
        sourceObservedAt: acceptedReview.reviewedAt, sourceReviewedAt: acceptedReview.reviewedAt,
        preconditions: expect.arrayContaining([expect.stringContaining('zone autoritaire')]),
        impacts: expect.any(Array), rollback: expect.stringContaining('Restaurer'),
      }) }),
      expect.objectContaining({ upsert: true, new: true, runValidators: true }),
    )
    expect(result.executionAvailable).toBe(false)
    expect(result.planDigest).toMatch(/^[a-f0-9]{64}$/)
  })

  it('rejects unreviewed, rejected and mismatched proposals', async () => {
    findReview.mockReturnValue({ lean: () => Promise.resolve(null) })
    await expect(createHisOperatorChangePlanDraft({ ownerId, actorId, previewId, request }))
      .rejects.toMatchObject({ code: 'not_found' })
    findReview.mockReturnValue({ lean: () => Promise.resolve({ ...acceptedReview, decision: 'rejected' }) })
    await expect(createHisOperatorChangePlanDraft({ ownerId, actorId, previewId, request }))
      .rejects.toMatchObject({ code: 'not_accepted' })
    findReview.mockReturnValue({ lean: () => Promise.resolve(acceptedReview) })
    await expect(createHisOperatorChangePlanDraft({
      ownerId, actorId, previewId, request: { ...request, proposal: { ...request.proposal, targetValue: 'not an address' } },
    })).rejects.toMatchObject({ code: 'invalid' })
    await expect(createHisOperatorChangePlanDraft({
      ownerId, actorId, previewId,
      request: { ...request, proposal: { ...request.proposal, recordName: 'other.example.com' } },
    })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('rejects drafts when SWAG observations are newer than the review or older than five minutes', async () => {
    findReview.mockReturnValue({ lean: () => Promise.resolve(acceptedReview) })
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({ observedAt: new Date(acceptedReview.reviewedAt.getTime() + 1), routeSnapshotDigest: 'b'.repeat(64) }))
    await expect(createHisOperatorChangePlanDraft({ ownerId, actorId, previewId, request }))
      .rejects.toMatchObject({ code: 'expired' })
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({ observedAt: new Date(Date.now() - 5 * 60 * 1000 - 1), routeSnapshotDigest: 'a'.repeat(64) }))
    await expect(createHisOperatorChangePlanDraft({ ownerId, actorId, previewId, request }))
      .rejects.toMatchObject({ code: 'expired' })
  })

  it('rejects a replacement SWAG job even when its snapshot digest and timestamp are unchanged', async () => {
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({
      jobId: '22222222-2222-4222-8222-222222222222',
      observedAt: acceptedReview.reviewedAt,
      routeSnapshotDigest: acceptedReview.routeSnapshotDigest,
    }))
    await expect(createHisOperatorChangePlanDraft({ ownerId, actorId, previewId, request }))
      .rejects.toMatchObject({ code: 'expired' })
  })

  it('rejects accepted reviews older than 24 hours or dated in the future', async () => {
    findReview.mockReturnValue({ lean: () => Promise.resolve({ ...acceptedReview, reviewedAt: new Date(Date.now() - 24 * 60 * 60 * 1000 - 1) }) })
    await expect(createHisOperatorChangePlanDraft({ ownerId, actorId, previewId, request }))
      .rejects.toMatchObject({ code: 'expired' })
    findReview.mockReturnValue({ lean: () => Promise.resolve({ ...acceptedReview, reviewedAt: new Date(Date.now() + 60_000) }) })
    await expect(createHisOperatorChangePlanDraft({ ownerId, actorId, previewId, request }))
      .rejects.toMatchObject({ code: 'expired' })
  })

  it('accepts a well-formed SWAG route proposal', async () => {
    findReview.mockReturnValue({ lean: () => Promise.resolve({ ...acceptedReview, kind: 'route-owner-review' }) })
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({ jobId: acceptedReview.sourceJobId, observedAt: acceptedReview.reviewedAt, routeSnapshotDigest: acceptedReview.routeSnapshotDigest }))
    findOneAndUpdate.mockImplementation((_filter: unknown, update: { $setOnInsert: object }) => queryResult({ ...update.$setOnInsert, _id: '507f1f77bcf86cd799439013' }))
    const result = createHisOperatorChangePlanDraft({
      ownerId, actorId, previewId,
      request: { idempotencyKey: 'route-review-ok', proposal: {
        routeFile: 'app.subdomain.conf', serviceId: 'docker', upstreamHost: '192.0.2.20', upstreamPort: 8080,
      } },
    })
    await expect(result).resolves.toBeDefined()
  })

  it('validates TLS SAN and safe SWAG route filenames', async () => {
    findReview.mockReturnValue({ lean: () => Promise.resolve({ ...acceptedReview, kind: 'tls-san-review' }) })
    await expect(createHisOperatorChangePlanDraft({
      ownerId, actorId, previewId,
      request: { idempotencyKey: 'tls-review-001', proposal: {
        hostname: 'app.example.com', expectedSans: ['other.example.com'],
        certificateSource: 'existing-acme', challengeMethod: 'http-01',
      } },
    })).rejects.toMatchObject({ code: 'invalid' })
    findReview.mockReturnValue({ lean: () => Promise.resolve({ ...acceptedReview, kind: 'route-owner-review' }) })
    await expect(createHisOperatorChangePlanDraft({
      ownerId, actorId, previewId,
      request: { idempotencyKey: 'route-review-01', proposal: {
        routeFile: '../evil.subdomain.conf', serviceId: 'docker',
        upstreamHost: '192.0.2.20', upstreamPort: 8080,
      } },
    })).rejects.toMatchObject({ code: 'invalid' })
    await expect(createHisOperatorChangePlanDraft({
      ownerId, actorId, previewId,
      request: { idempotencyKey: 'route-review-02', proposal: {
        routeFile: 'app.subdomain.conf', serviceId: 'unknown-service',
        upstreamHost: '192.0.2.20', upstreamPort: 8080,
      } },
    })).rejects.toMatchObject({ code: 'invalid' })
    await expect(createHisOperatorChangePlanDraft({
      ownerId, actorId, previewId,
      request: { idempotencyKey: 'route-review-03', proposal: {
        routeFile: 'app.subdomain.conf', serviceId: 'docker',
        upstreamHost: '999.999.999.999', upstreamPort: 8080,
      } },
    })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('requires an exact digest and explicit impact acknowledgement for manual review', async () => {
    const decision = { planDigest: 'a'.repeat(64), decision: 'approve-for-manual-review', acknowledgeImpacts: true }
    expect(hisOperatorChangePlanDecisionSchema.safeParse(decision).success).toBe(true)
    expect(hisOperatorChangePlanDecisionSchema.safeParse({ ...decision, acknowledgeImpacts: false }).success).toBe(false)
    expect(hisOperatorChangePlanDecisionSchema.safeParse({ ...decision, extra: true }).success).toBe(false)
  })

  it('atomically records a digest-bound manual review decision without enabling execution', async () => {
    const draftId = '507f1f77bcf86cd799439013'
    const updated = { _id: draftId, ownerId, planDigest: 'a'.repeat(64), status: 'approved-for-manual-review', executionAvailable: false }
    findOneAndUpdate.mockReturnValue(queryResult(updated))
    const result = await decideHisOperatorChangePlanDraft({
      ownerId, actorId, draftId,
      decision: { planDigest: 'a'.repeat(64), decision: 'approve-for-manual-review', acknowledgeImpacts: true },
    })
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId, planDigest: 'a'.repeat(64), status: 'draft', expiresAt: expect.any(Object) }),
      expect.objectContaining({ $set: expect.objectContaining({ status: 'approved-for-manual-review', reviewedBy: actorId }) }),
      { new: true, runValidators: true },
    )
    expect(result.executionAvailable).toBe(false)
  })

  it('revalidates SWAG observations before approving a draft for manual review', async () => {
    const draftId = '507f1f77bcf86cd799439013'
    findOne.mockReturnValue({ lean: () => Promise.resolve({ _id: draftId, previewId, ownerId, status: 'draft' }) })
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({ observedAt: new Date(acceptedReview.reviewedAt.getTime() + 1), routeSnapshotDigest: 'a'.repeat(64) }))
    await expect(decideHisOperatorChangePlanDraft({
      ownerId, actorId, draftId,
      decision: { planDigest: 'a'.repeat(64), decision: 'approve-for-manual-review', acknowledgeImpacts: true },
    })).rejects.toMatchObject({ code: 'expired' })
    const [filter, update, options] = findOneAndUpdate.mock.calls[0]
    expect(filter).toMatchObject({ ownerId, status: 'draft' })
    expect(filter._id.toString()).toBe(draftId)
    expect(update.$set).toMatchObject({ status: 'stale', staleReason: 'observation-superseded' })
    expect(update.$set.staleAt).toBeInstanceOf(Date)
    expect(options).toEqual({ new: true, runValidators: true })
  })

  it('invalidates approval when the source job is replaced without changing snapshot or timestamp', async () => {
    const draftId = '507f1f77bcf86cd799439013'
    findOne.mockReturnValue({ lean: () => Promise.resolve({
      _id: draftId, previewId, ownerId, status: 'draft', planDigest: 'a'.repeat(64),
      sourceJobId: acceptedReview.sourceJobId, routeSnapshotDigest: acceptedReview.routeSnapshotDigest,
      sourceObservedAt: acceptedReview.reviewedAt, sourceReviewedAt: acceptedReview.reviewedAt,
    }) })
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({
      jobId: '22222222-2222-4222-8222-222222222222',
      observedAt: acceptedReview.reviewedAt,
      routeSnapshotDigest: acceptedReview.routeSnapshotDigest,
    }))
    await expect(decideHisOperatorChangePlanDraft({
      ownerId, actorId, draftId,
      decision: { planDigest: 'a'.repeat(64), decision: 'approve-for-manual-review', acknowledgeImpacts: true },
    })).rejects.toMatchObject({ code: 'expired' })
    expect(findOneAndUpdate.mock.calls[0][1].$set).toMatchObject({
      status: 'stale', staleReason: 'observation-superseded',
    })
  })

  it('rejects stale digests, repeated decisions and expired drafts', async () => {
    const draftId = '507f1f77bcf86cd799439013'
    findOneAndUpdate.mockReturnValue(queryResult(null))
    findOne.mockReturnValue({ lean: () => Promise.resolve({
      ownerId, expiresAt: new Date(Date.now() + 60_000), planDigest: 'b'.repeat(64), status: 'draft',
    }) })
    await expect(decideHisOperatorChangePlanDraft({
      ownerId, actorId, draftId,
      decision: { planDigest: 'a'.repeat(64), decision: 'reject', acknowledgeImpacts: true },
    })).rejects.toMatchObject({ code: 'conflict' })
    findOne.mockReturnValue({ lean: () => Promise.resolve({
      ownerId, expiresAt: new Date(Date.now() - 60_000), planDigest: 'a'.repeat(64), status: 'draft',
    }) })
    await expect(decideHisOperatorChangePlanDraft({
      ownerId, actorId, draftId,
      decision: { planDigest: 'a'.repeat(64), decision: 'reject', acknowledgeImpacts: true },
    })).rejects.toMatchObject({ code: 'expired' })
  })

  it('loads all reviews in one owner-scoped query when reconciling multiple drafts', async () => {
    const rows = [
      { _id: '507f1f77bcf86cd799439013', previewId: 'preview-1', status: 'draft' },
      { _id: '507f1f77bcf86cd799439014', previewId: 'preview-2', status: 'approved-for-manual-review' },
    ]
    findDrafts.mockReturnValueOnce(queryResult(rows)).mockReturnValueOnce(queryResult(rows))
    findReviews.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue([
      { previewId: 'preview-1', decision: 'accepted_for_planning', reviewedAt: new Date(Date.now() - 1000), sourceJobId: '11111111-1111-4111-8111-111111111111', routeSnapshotDigest: 'a'.repeat(64) },
      { previewId: 'preview-2', decision: 'accepted_for_planning', reviewedAt: new Date(Date.now() - 1000), sourceJobId: '11111111-1111-4111-8111-111111111111', routeSnapshotDigest: 'a'.repeat(64) },
    ]) })
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({ jobId: '11111111-1111-4111-8111-111111111111', observedAt: new Date(), routeSnapshotDigest: 'b'.repeat(64) }))
    findOneAndUpdate.mockReturnValue(queryResult(null))
    await listHisOperatorChangePlanDrafts(ownerId)
    expect(findReviews).toHaveBeenCalledTimes(1)
    expect(findReviews).toHaveBeenCalledWith({ ownerId, previewId: { $in: ['preview-1', 'preview-2'] } })
    expect(findReview).not.toHaveBeenCalled()
    expect(findOneAndUpdate).toHaveBeenCalledTimes(2)
  })

  it('lists only the current owner drafts and rejects invalid identities', async () => {
    const rows = [{ previewId }]
    const activeQuery = { select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue([]) }
    const query = queryResult(rows)
    findDrafts.mockReturnValueOnce(activeQuery).mockReturnValueOnce(query)
    await expect(listHisOperatorChangePlanDrafts(ownerId)).resolves.toBe(rows)
    expect(findDrafts).toHaveBeenNthCalledWith(1, { ownerId, status: { $in: ['draft', 'approved-for-manual-review'] } })
    expect(findDrafts).toHaveBeenNthCalledWith(2, { ownerId })
    expect(query.limit).toHaveBeenCalledWith(100)
    await expect(listHisOperatorChangePlanDrafts('invalid')).rejects.toThrow('Invalid change plan draft owner')
  })

  it('persists stale status when the reviewed SWAG snapshot changes', async () => {
    const draftId = '507f1f77bcf86cd799439013'
    const rows = [{ _id: draftId, previewId, status: 'draft' }]
    const activeQuery = { select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(rows) }
    const listQuery = queryResult(rows)
    findDrafts.mockReturnValueOnce(activeQuery).mockReturnValueOnce(listQuery)
    const reviewedAt = new Date()
    findReviews.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: () => Promise.resolve([{ previewId, decision: 'accepted_for_planning', reviewedAt, sourceJobId: '11111111-1111-4111-8111-111111111111', routeSnapshotDigest: 'a'.repeat(64) }]) })
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({ jobId: '11111111-1111-4111-8111-111111111111', observedAt: new Date(reviewedAt.getTime() - 1000), routeSnapshotDigest: 'b'.repeat(64) }))
    findOneAndUpdate.mockReturnValue(queryResult({ ...rows[0], status: 'stale' }))
    await expect(listHisOperatorChangePlanDrafts(ownerId)).resolves.toBe(rows)
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { _id: draftId, ownerId, status: 'draft' },
      { $set: { status: 'stale', staleReason: 'snapshot-changed', staleAt: expect.any(Date) } },
      { new: true, runValidators: true },
    )
  })

  it.each([
    ['observation-missing', undefined, { decision: 'accepted_for_planning', reviewedAt: new Date(), routeSnapshotDigest: 'a'.repeat(64) }],
    ['observation-stale', { jobId: '11111111-1111-4111-8111-111111111111', observedAt: new Date(Date.now() - 6 * 60 * 1000), routeSnapshotDigest: 'a'.repeat(64) }, { decision: 'accepted_for_planning', reviewedAt: new Date(), sourceJobId: '11111111-1111-4111-8111-111111111111', routeSnapshotDigest: 'a'.repeat(64) }],
    ['review-missing', { jobId: '11111111-1111-4111-8111-111111111111', observedAt: new Date(), routeSnapshotDigest: 'a'.repeat(64) }, undefined],
  ] as const)('persists %s as the stale cause', async (reason, observation, review) => {
    const draftId = '507f1f77bcf86cd799439013'
    const rows = [{ _id: draftId, previewId, status: 'draft' }]
    findDrafts.mockReturnValueOnce({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(rows) })
      .mockReturnValueOnce(queryResult(rows))
    findReviews.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: () => Promise.resolve(review ? [{ previewId, ...review }] : []) })
    findLatestSwagObservation.mockReturnValue(latestSwagObservation(observation))
    findOneAndUpdate.mockReturnValue(queryResult({ ...rows[0], status: 'stale', staleReason: reason }))
    await listHisOperatorChangePlanDrafts(ownerId)
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { _id: draftId, ownerId, status: 'draft' },
      { $set: { status: 'stale', staleReason: reason, staleAt: expect.any(Date) } },
      { new: true, runValidators: true },
    )
  })

  it('invalidates a draft when a newer SWAG observation arrives with the same digest', async () => {
    const draftId = '507f1f77bcf86cd799439013'
    const reviewedAt = new Date(Date.now() - 1000)
    const rows = [{ _id: draftId, previewId, status: 'draft' }]
    findDrafts.mockReturnValueOnce({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(rows) })
      .mockReturnValueOnce(queryResult(rows))
    findReviews.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: () => Promise.resolve([{ previewId, decision: 'accepted_for_planning', reviewedAt, sourceJobId: '11111111-1111-4111-8111-111111111111', routeSnapshotDigest: 'a'.repeat(64) }]) })
    findLatestSwagObservation.mockReturnValue(latestSwagObservation({ jobId: '22222222-2222-4222-8222-222222222222', observedAt: new Date(), routeSnapshotDigest: 'a'.repeat(64) }))
    findOneAndUpdate.mockReturnValue(queryResult({ ...rows[0], status: 'stale', staleReason: 'observation-superseded' }))
    await listHisOperatorChangePlanDrafts(ownerId)
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { _id: draftId, ownerId, status: 'draft' },
      { $set: { status: 'stale', staleReason: 'observation-superseded', staleAt: expect.any(Date) } },
      { new: true, runValidators: true },
    )
  })
})
