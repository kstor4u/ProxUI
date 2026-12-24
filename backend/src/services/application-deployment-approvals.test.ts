import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findOne, findOneAndUpdate, updateOne, livePreview, revalidate, appendEvent } = vi.hoisted(() => ({
  findOne: vi.fn(), findOneAndUpdate: vi.fn(), updateOne: vi.fn(), livePreview: vi.fn(), revalidate: vi.fn(), appendEvent: vi.fn(),
}))
vi.mock('../models/ApplicationDeploymentPlan.js', () => ({
  ApplicationDeploymentPlan: { findOne, findOneAndUpdate, updateOne },
}))
vi.mock('./application-deployment-live-preview.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./application-deployment-live-preview.js')>(),
  createLiveApplicationDeploymentPreview: livePreview,
}))
vi.mock('./application-deployment-plans.js', () => ({ revalidateApplicationDeploymentPlan: revalidate }))
vi.mock('./application-deployment-plan-events.js', () => ({ appendApplicationDeploymentPlanEvent: appendEvent }))

import { approveApplicationDeploymentPlan, revokeApplicationDeploymentPlanApproval, ApplicationDeploymentApprovalError } from './application-deployment-approvals.js'

const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const planId = '507f1f77bcf86cd799439013'
const digest = 'a'.repeat(64)
const now = new Date('2026-12-22T12:00:00.000Z')
const stored = () => ({
  _id: planId, ownerId, idempotencyKey: '00000000-0000-4000-8000-000000000001',
  status: 'preview', planDigest: digest,
  preview: {
    template: { templateId: 'paperless-default', version: '2.14.7' },
    desired: { resourceProfile: 'minimal', allocatedResources: { vcpu: 2, memoryMiB: 2048, diskGiB: 80 } },
    target: { serverId: '507f1f77bcf86cd799439014', node: 'pve-1', guestId: 204 },
  },
})
function query(value: unknown) { return { lean: vi.fn().mockResolvedValue(value) } }

describe('application deployment approval', () => {
  beforeEach(() => vi.clearAllMocks())

  it('requires exact digest confirmation before reading a plan', async () => {
    await expect(approveApplicationDeploymentPlan({
      ownerId, actorId, planId, expectedPlanDigest: digest, confirmation: 'APPROVE wrong', allowedCidrs: [], now,
    })).rejects.toBeInstanceOf(ApplicationDeploymentApprovalError)
    expect(findOne).not.toHaveBeenCalled()
  })

  it('recollects live evidence and CAS-approves the exact fresh plan without execution', async () => {
    findOne.mockReturnValue(query(stored()))
    livePreview.mockResolvedValue({
      preview: { planDigest: digest, readyForReview: true },
      freshness: {
        templateDigest: 'b'.repeat(64), catalogDigest: 'c'.repeat(64), inventoryDigest: 'd'.repeat(64),
        policyDigest: 'e'.repeat(64), parameterDigest: 'f'.repeat(64),
        target: { serverId: stored().preview.target.serverId, node: 'pve-1', guestType: 'lxc', guestId: 204 },
      },
    })
    revalidate.mockResolvedValue({ canApprove: true, status: 'preview', staleReasons: [] })
    const approved = { _id: planId, status: 'approved', planDigest: digest }
    const updatedQuery = { select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(approved) }
    findOneAndUpdate.mockReturnValue(updatedQuery)

    await expect(approveApplicationDeploymentPlan({
      ownerId, actorId, planId, expectedPlanDigest: digest, confirmation: 'APPROVE ' + digest,
      parameters: {}, allowedCidrs: [], now,
    })).resolves.toEqual(approved)

    expect(livePreview).toHaveBeenCalledWith(expect.objectContaining({
      persist: false, idempotencyKey: stored().idempotencyKey, guestId: 204,
    }))
    expect(revalidate).toHaveBeenCalledWith(ownerId, planId, expect.objectContaining({ parameterDigest: 'f'.repeat(64) }), now, actorId)
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: planId, ownerId, status: 'preview', planDigest: digest, expiresAt: { $gt: now } }),
      { $set: { status: 'approved', approvedBy: actorId, approvedAt: now, approvedDigest: digest } },
      { new: true, runValidators: true },
    )
    expect(appendEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'preview.approved', planDigest: digest }))
  })

  it('revokes an approved plan with an exact digest and compare-and-set', async () => {
    findOne.mockReturnValue(query({ ...stored(), status: 'approved', approvedDigest: digest }))
    const revoked = { _id: planId, status: 'revoked', planDigest: digest }
    const updatedQuery = { select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(revoked) }
    findOneAndUpdate.mockReturnValue(updatedQuery)
    await expect(revokeApplicationDeploymentPlanApproval({
      ownerId, actorId, planId, expectedPlanDigest: digest, confirmation: 'REVOKE ' + digest, now,
    })).resolves.toEqual(revoked)
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: planId, ownerId, status: 'approved', planDigest: digest, approvedDigest: digest }),
      { $set: { status: 'revoked', revokedBy: actorId, revokedAt: now, revokedDigest: digest } },
      { new: true, runValidators: true },
    )
    expect(appendEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'preview.revoked', planDigest: digest }))
  })

  it('does not disclose or revalidate a plan owned by another account', async () => {
    findOne.mockReturnValue(query(null))
    await expect(approveApplicationDeploymentPlan({
      ownerId, actorId, planId, expectedPlanDigest: digest, confirmation: 'APPROVE ' + digest,
      parameters: {}, allowedCidrs: [], now,
    })).rejects.toMatchObject({ code: 'not_found' })
    expect(findOne).toHaveBeenCalledWith({ _id: planId, ownerId })
    expect(livePreview).not.toHaveBeenCalled()
    expect(findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('does not revoke a plan owned by another account', async () => {
    findOne.mockReturnValue(query(null))
    await expect(revokeApplicationDeploymentPlanApproval({
      ownerId, actorId, planId, expectedPlanDigest: digest, confirmation: 'REVOKE ' + digest, now,
    })).rejects.toMatchObject({ code: 'not_found' })
    expect(findOne).toHaveBeenCalledWith({ _id: planId, ownerId })
    expect(findOneAndUpdate).not.toHaveBeenCalled()
    expect(appendEvent).not.toHaveBeenCalled()
  })

  it('does not overwrite a concurrent approval or append a false approval event', async () => {
    findOne.mockReturnValue(query(stored()))
    livePreview.mockResolvedValue({
      preview: { planDigest: digest, readyForReview: true },
      freshness: {
        templateDigest: 'b'.repeat(64), catalogDigest: 'c'.repeat(64), inventoryDigest: 'd'.repeat(64),
        policyDigest: 'e'.repeat(64), parameterDigest: 'f'.repeat(64),
        target: { serverId: stored().preview.target.serverId, node: 'pve-1', guestType: 'lxc', guestId: 204 },
      },
    })
    revalidate.mockResolvedValue({ canApprove: true, status: 'preview', staleReasons: [] })
    findOneAndUpdate.mockReturnValue({
      select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(null),
    })
    await expect(approveApplicationDeploymentPlan({
      ownerId, actorId, planId, expectedPlanDigest: digest, confirmation: 'APPROVE ' + digest,
      parameters: {}, allowedCidrs: [], now,
    })).rejects.toMatchObject({ code: 'conflict' })
    expect(appendEvent).not.toHaveBeenCalled()
  })

  it('does not revoke after another actor changes the approval state', async () => {
    findOne.mockReturnValue(query({ ...stored(), status: 'approved', approvedDigest: digest }))
    findOneAndUpdate.mockReturnValue({
      select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(null),
    })
    await expect(revokeApplicationDeploymentPlanApproval({
      ownerId, actorId, planId, expectedPlanDigest: digest, confirmation: 'REVOKE ' + digest, now,
    })).rejects.toMatchObject({ code: 'conflict' })
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: planId, ownerId, status: 'approved', planDigest: digest, approvedDigest: digest }),
      expect.any(Object), expect.any(Object),
    )
    expect(appendEvent).not.toHaveBeenCalled()
  })

  it('refuses approval when live evidence invalidates the plan', async () => {
    findOne.mockReturnValue(query(stored()))
    livePreview.mockResolvedValue({
      preview: { planDigest: 'b'.repeat(64), readyForReview: true },
      freshness: {
        templateDigest: 'b'.repeat(64), catalogDigest: 'c'.repeat(64), inventoryDigest: 'd'.repeat(64),
        policyDigest: 'e'.repeat(64), parameterDigest: 'f'.repeat(64),
        target: { serverId: stored().preview.target.serverId, node: 'pve-1', guestType: 'lxc', guestId: 204 },
      },
    })
    revalidate.mockResolvedValue({ canApprove: false, status: 'invalidated', staleReasons: ['inventory_changed'] })
    await expect(approveApplicationDeploymentPlan({
      ownerId, actorId, planId, expectedPlanDigest: digest, confirmation: 'APPROVE ' + digest,
      parameters: {}, allowedCidrs: [], now,
    })).rejects.toMatchObject({ code: 'stale' })
    expect(findOneAndUpdate).not.toHaveBeenCalled()
  })
})
