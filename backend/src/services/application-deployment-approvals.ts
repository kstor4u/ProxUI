import { Types } from 'mongoose'
import { ApplicationDeploymentPlan } from '../models/ApplicationDeploymentPlan.js'
import { createLiveApplicationDeploymentPreview, LiveDeploymentPreviewError } from './application-deployment-live-preview.js'
import { revalidateApplicationDeploymentPlan } from './application-deployment-plans.js'
import { appendApplicationDeploymentPlanEvent } from './application-deployment-plan-events.js'

export class ApplicationDeploymentApprovalError extends Error {
  constructor(public readonly code: 'invalid' | 'not_found' | 'stale' | 'conflict' | 'unavailable', message: string) {
    super(message)
    this.name = 'ApplicationDeploymentApprovalError'
  }
}

/** Approves only an exact, freshly re-collected plan. This does not execute or dispatch anything. */
export async function approveApplicationDeploymentPlan(input: {
  ownerId: string
  actorId: string
  planId: string
  expectedPlanDigest: string
  confirmation: string
  parameters?: unknown
  allowedCidrs: string[]
  now?: Date
}) {
  const now = input.now ?? new Date()
  if (![input.ownerId, input.actorId, input.planId].every(Types.ObjectId.isValid)
    || !/^[a-f0-9]{64}$/.test(input.expectedPlanDigest)
    || input.confirmation !== 'APPROVE ' + input.expectedPlanDigest
    || !Number.isFinite(now.getTime())) {
    throw new ApplicationDeploymentApprovalError('invalid', 'Invalid deployment approval confirmation.')
  }

  const stored = await ApplicationDeploymentPlan.findOne({
    _id: input.planId, ownerId: input.ownerId,
  }).lean()
  if (!stored) throw new ApplicationDeploymentApprovalError('not_found', 'Deployment plan not found.')
  if (stored.status !== 'preview' || stored.planDigest !== input.expectedPlanDigest) {
    throw new ApplicationDeploymentApprovalError('conflict', 'Deployment plan is no longer reviewable.')
  }

  let live: Awaited<ReturnType<typeof createLiveApplicationDeploymentPreview>>
  try {
    live = await createLiveApplicationDeploymentPreview({
      ownerId: input.ownerId,
      actorId: input.actorId,
      idempotencyKey: stored.idempotencyKey,
      templateId: stored.preview.template.templateId,
      appVersion: stored.preview.template.version,
      serverId: stored.preview.target.serverId,
      node: stored.preview.target.node,
      guestId: stored.preview.target.guestId,
      parameters: input.parameters ?? {},
      resourceProfile: stored.preview.desired?.resourceProfile ?? 'minimal',
      customResources: stored.preview.desired?.resourceProfile === 'custom' ? stored.preview.desired.allocatedResources : undefined,
      allowedCidrs: input.allowedCidrs,
      now,
      persist: false,
    })
  } catch (error) {
    const staleReason = error instanceof LiveDeploymentPreviewError
      ? error.code === 'invalid' ? 'parameters_changed' : error.code === 'not_found' ? 'target_changed' : undefined
      : undefined
    if (staleReason) {
      const invalidated = await ApplicationDeploymentPlan.updateOne(
        { _id: input.planId, ownerId: input.ownerId, status: 'preview', planDigest: stored.planDigest },
        { $set: { status: 'invalidated', staleReasons: [staleReason] } },
      )
      if (invalidated.modifiedCount === 1) await appendApplicationDeploymentPlanEvent({
        ownerId: input.ownerId, planId: input.planId, actorId: input.actorId,
        type: 'preview.invalidated', planDigest: stored.planDigest, staleReasons: [staleReason], occurredAt: now,
      })
      throw new ApplicationDeploymentApprovalError('stale', 'The target, template or secret references changed. Create a new preview.')
    }
    throw new ApplicationDeploymentApprovalError('unavailable', 'Live target state could not be revalidated; approval was not recorded.')
  }

  const currentState = {
    templateDigest: live.freshness.templateDigest,
    catalogDigest: live.freshness.catalogDigest,
    inventoryDigest: live.freshness.inventoryDigest,
    target: live.freshness.target,
    policyDigest: live.freshness.policyDigest,
    parameterDigest: live.freshness.parameterDigest,
  }
  const revalidated = await revalidateApplicationDeploymentPlan(input.ownerId, input.planId, currentState, now, input.actorId)
  if (!revalidated || !revalidated.canApprove || live.preview.planDigest !== stored.planDigest || !live.preview.readyForReview) {
    if (revalidated?.canApprove) {
      const invalidated = await ApplicationDeploymentPlan.updateOne(
        { _id: input.planId, ownerId: input.ownerId, status: 'preview', planDigest: stored.planDigest },
        { $set: { status: 'invalidated', staleReasons: ['plan_digest_changed'] } },
      )
      if (invalidated.modifiedCount === 1) await appendApplicationDeploymentPlanEvent({
        ownerId: input.ownerId, planId: input.planId, actorId: input.actorId,
        type: 'preview.invalidated', planDigest: stored.planDigest,
        staleReasons: ['plan_digest_changed'], occurredAt: now,
      })
    }
    throw new ApplicationDeploymentApprovalError('stale', 'The preview changed or is no longer ready. Create a new preview before approval.')
  }

  const approved = await ApplicationDeploymentPlan.findOneAndUpdate({
    _id: input.planId,
    ownerId: input.ownerId,
    status: 'preview',
    planDigest: input.expectedPlanDigest,
    expiresAt: { $gt: now },
  }, {
    $set: {
      status: 'approved',
      approvedBy: input.actorId,
      approvedAt: now,
      approvedDigest: input.expectedPlanDigest,
    },
  }, { new: true, runValidators: true }).select('-ownerId -createdBy -freshness -idempotencyKey -approvedBy -revokedBy').lean()

  if (!approved) throw new ApplicationDeploymentApprovalError('conflict', 'Deployment plan changed during approval.')
  await appendApplicationDeploymentPlanEvent({
    ownerId: input.ownerId, planId: input.planId, actorId: input.actorId,
    type: 'preview.approved', planDigest: input.expectedPlanDigest, occurredAt: now,
  })
  return approved
}


/** Revoke a recorded approval before any future execution capability is considered. */
export async function revokeApplicationDeploymentPlanApproval(input: {
  ownerId: string
  actorId: string
  planId: string
  expectedPlanDigest: string
  confirmation: string
  now?: Date
}) {
  const now = input.now ?? new Date()
  if (![input.ownerId, input.actorId, input.planId].every(Types.ObjectId.isValid)
    || !/^[a-f0-9]{64}$/.test(input.expectedPlanDigest)
    || input.confirmation !== 'REVOKE ' + input.expectedPlanDigest
    || !Number.isFinite(now.getTime())) {
    throw new ApplicationDeploymentApprovalError('invalid', 'Invalid deployment approval revocation confirmation.')
  }
  const plan = await ApplicationDeploymentPlan.findOne({
    _id: input.planId, ownerId: input.ownerId,
  }).lean()
  if (!plan) throw new ApplicationDeploymentApprovalError('not_found', 'Deployment plan not found.')
  if (plan.status !== 'approved' || plan.approvedDigest !== input.expectedPlanDigest) {
    throw new ApplicationDeploymentApprovalError('conflict', 'Deployment plan has no matching active approval.')
  }
  const revoked = await ApplicationDeploymentPlan.findOneAndUpdate({
    _id: input.planId, ownerId: input.ownerId, status: 'approved',
    planDigest: input.expectedPlanDigest, approvedDigest: input.expectedPlanDigest,
  }, {
    $set: {
      status: 'revoked',
      revokedBy: input.actorId,
      revokedAt: now,
      revokedDigest: input.expectedPlanDigest,
    },
  }, { new: true, runValidators: true }).select('-ownerId -createdBy -freshness -idempotencyKey -approvedBy -revokedBy').lean()
  if (!revoked) throw new ApplicationDeploymentApprovalError('conflict', 'Deployment approval changed during revocation.')
  await appendApplicationDeploymentPlanEvent({
    ownerId: input.ownerId, planId: input.planId, actorId: input.actorId,
    type: 'preview.revoked', planDigest: input.expectedPlanDigest, occurredAt: now,
  })
  return revoked
}
