import { Types } from 'mongoose'
import { ApplicationDeploymentPlanEvent } from '../models/ApplicationDeploymentPlanEvent.js'

export type DeploymentPlanEventType = 'preview.created' | 'preview.reused' | 'preview.invalidated' | 'preview.expired' | 'preview.approved' | 'preview.revoked' | 'preview.revoked'

export async function appendApplicationDeploymentPlanEvent(input: {
  ownerId: string
  planId: string
  actorId?: string
  type: DeploymentPlanEventType
  planDigest: string
  staleReasons?: string[]
  occurredAt?: Date
}) {
  if (!Types.ObjectId.isValid(input.ownerId) || !Types.ObjectId.isValid(input.planId)
    || (input.actorId !== undefined && !Types.ObjectId.isValid(input.actorId))
    || !/^[a-f0-9]{64}$/.test(input.planDigest)
    || (input.staleReasons ?? []).length > 10
    || (input.staleReasons ?? []).some((reason) => !/^[a-z_]{1,48}$/.test(reason))) {
    throw new Error('Invalid deployment plan event')
  }
  return ApplicationDeploymentPlanEvent.create({
    ownerId: input.ownerId,
    planId: input.planId,
    actorId: input.actorId,
    type: input.type,
    planDigest: input.planDigest,
    staleReasons: input.staleReasons ?? [],
    occurredAt: input.occurredAt ?? new Date(),
  })
}

export async function listApplicationDeploymentPlanEvents(ownerId: string, planId: string, limit = 50) {
  if (!Types.ObjectId.isValid(ownerId) || !Types.ObjectId.isValid(planId)
    || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Invalid deployment plan event query')
  }
  return ApplicationDeploymentPlanEvent.find({ ownerId, planId })
    .select('-ownerId -actorId')
    .sort({ occurredAt: 1, _id: 1 })
    .limit(limit)
    .lean()
}
