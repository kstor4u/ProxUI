import { Types } from 'mongoose'
import { ApplicationDeploymentPlan } from '../models/ApplicationDeploymentPlan.js'
import {
  evaluateApplicationDeploymentPreviewFreshness,
  type ApplicationDeploymentPreviewCurrentState,
  type ApplicationDeploymentPreviewFreshnessInput,
} from './application-deployment-preview-freshness.js'

const digestPattern = /^[a-f0-9]{64}$/
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export type PersistableDeploymentPreview = {
  planDigest: string
  generatedAt: string
  expiresAt: string
  readyForReview: boolean
  executionAvailable: false
  target: { serverId: string; node: string; guestType: 'qemu' | 'lxc'; guestId: number }
  [key: string]: unknown
}

function assertIdentity(ownerId: string, actorId?: string) {
  if (!Types.ObjectId.isValid(ownerId) || (actorId !== undefined && !Types.ObjectId.isValid(actorId))) {
    throw new Error('Invalid deployment plan identity')
  }
}

function assertFreshness(freshness: ApplicationDeploymentPreviewFreshnessInput) {
  if (![freshness.templateDigest, freshness.catalogDigest, freshness.inventoryDigest, freshness.policyDigest].every((value) => digestPattern.test(value))) {
    throw new Error('Invalid deployment plan freshness digest')
  }
  if (!freshness.target.serverId || !freshness.target.node || !Number.isSafeInteger(freshness.target.guestId) || freshness.target.guestId < 100) {
    throw new Error('Invalid deployment plan target')
  }
}

export async function persistApplicationDeploymentPreview(
  ownerId: string,
  actorId: string,
  idempotencyKey: string,
  preview: PersistableDeploymentPreview,
  freshness: ApplicationDeploymentPreviewFreshnessInput,
  now: Date = new Date(),
) {
  assertIdentity(ownerId, actorId)
  if (!uuidPattern.test(idempotencyKey)) throw new Error('Invalid deployment plan idempotency key')
  if (!preview || typeof preview !== 'object' || !digestPattern.test(preview.planDigest)
    || preview.executionAvailable !== false || typeof preview.readyForReview !== 'boolean') {
    throw new Error('Invalid non-executable deployment preview')
  }
  const generatedAt = Date.parse(preview.generatedAt)
  const expiresAt = Date.parse(preview.expiresAt)
  if (!Number.isFinite(generatedAt) || !Number.isFinite(expiresAt) || expiresAt <= now.getTime()
    || expiresAt <= generatedAt || expiresAt - generatedAt > 5 * 60 * 1000) {
    throw new Error('Invalid deployment preview expiry')
  }
  assertFreshness(freshness)
  if (preview.target.serverId !== freshness.target.serverId
    || preview.target.node !== freshness.target.node
    || preview.target.guestType !== freshness.target.guestType
    || preview.target.guestId !== freshness.target.guestId) {
    throw new Error('Deployment preview target does not match freshness binding')
  }

  const existing = await ApplicationDeploymentPlan.findOne({ ownerId, idempotencyKey }).lean()
  if (existing) {
    if (existing.planDigest !== preview.planDigest) throw new Error('Deployment plan idempotency conflict')
    return { plan: existing, reused: true }
  }

  try {
    const plan = await ApplicationDeploymentPlan.create({
      ownerId, createdBy: actorId, idempotencyKey,
      planDigest: preview.planDigest,
      preview,
      freshness,
      status: preview.readyForReview ? 'preview' : 'blocked',
      staleReasons: [],
      expiresAt: new Date(expiresAt),
    })
    return { plan, reused: false }
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
    const raced = await ApplicationDeploymentPlan.findOne({ ownerId, idempotencyKey }).lean()
    if (!raced || raced.planDigest !== preview.planDigest) throw new Error('Deployment plan idempotency conflict')
    return { plan: raced, reused: true }
  }
}

export async function getApplicationDeploymentPlan(ownerId: string, planId: string) {
  assertIdentity(ownerId)
  if (!Types.ObjectId.isValid(planId)) throw new Error('Invalid deployment plan ID')
  return ApplicationDeploymentPlan.findOne({ _id: planId, ownerId }).lean()
}

export async function listApplicationDeploymentPlans(ownerId: string, limit = 20) {
  assertIdentity(ownerId)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid deployment plan limit')
  return ApplicationDeploymentPlan.find({ ownerId })
    .select('-freshness')
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .lean()
}

/** Revalidates a stored preview and permanently marks stale/expired records; it never approves or executes. */
export async function revalidateApplicationDeploymentPlan(
  ownerId: string,
  planId: string,
  current: ApplicationDeploymentPreviewCurrentState,
  now: Date = new Date(),
) {
  assertIdentity(ownerId)
  if (!Types.ObjectId.isValid(planId)) throw new Error('Invalid deployment plan ID')
  const plan = await ApplicationDeploymentPlan.findOne({ _id: planId, ownerId }).lean()
  if (!plan) return null
  if (plan.status !== 'preview') return { status: plan.status, canApprove: false, staleReasons: plan.staleReasons }
  const result = evaluateApplicationDeploymentPreviewFreshness(plan.freshness, current, now)
  if (!result.canApprove) {
    const status = result.staleReasons.includes('expired') ? 'expired' : 'invalidated'
    await ApplicationDeploymentPlan.updateOne(
      { _id: planId, ownerId, status: 'preview' },
      { $set: { status, staleReasons: result.staleReasons } },
    )
  }
  return { ...result, status: result.canApprove ? 'preview' as const : result.status === 'stale' && result.staleReasons.includes('expired') ? 'expired' as const : 'invalidated' as const }
}
