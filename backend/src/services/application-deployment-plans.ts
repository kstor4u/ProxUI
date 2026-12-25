import { Types } from 'mongoose'
import { z } from 'zod'
import { ApplicationDeploymentPlan } from '../models/ApplicationDeploymentPlan.js'
import { appendApplicationDeploymentPlanEvent } from './application-deployment-plan-events.js'
import {
  evaluateApplicationDeploymentPreviewFreshness,
  type ApplicationDeploymentPreviewCurrentState,
  type ApplicationDeploymentPreviewFreshnessInput,
} from './application-deployment-preview-freshness.js'

const digestPattern = /^[a-f0-9]{64}$/
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const deploymentPreviewSchema = z.object({
  schemaVersion: z.literal(1),
  template: z.object({
    templateId: z.string().min(1).max(96),
    appId: z.string().min(1).max(96),
    version: z.string().min(1).max(128),
    digest: z.string().regex(digestPattern),
  }).strict(),
  target: z.object({
    serverId: z.string().min(1).max(128),
    node: z.string().min(1).max(128),
    guestType: z.enum(['qemu', 'lxc']),
    guestId: z.number().int().min(100).max(999999999),
  }).strict(),
  desired: z.object({
    guestType: z.enum(['qemu', 'lxc']),
    architecture: z.string().min(1).max(32),
    resourceProfile: z.enum(['minimal', 'recommended', 'custom']),
    allocatedResources: z.object({ vcpu: z.number().int().min(1).max(256), memoryMiB: z.number().int().min(128).max(1048576), diskGiB: z.number().int().min(1).max(1048576) }).strict(),
    resources: z.object({
      minimum: z.object({ vcpu: z.number().int().positive(), memoryMiB: z.number().int().positive(), diskGiB: z.number().int().positive() }).strict(),
      recommended: z.object({ vcpu: z.number().int().positive(), memoryMiB: z.number().int().positive(), diskGiB: z.number().int().positive() }).strict(),
    }).strict(),
    disk: z.object({ storageClass: z.string().max(96), sizeGiB: z.number().int().positive() }).strict(),
    network: z.object({ bridge: z.string().max(64), vlanTag: z.number().int().min(1).max(4094).optional(), firewall: z.boolean() }).strict(),
    ports: z.array(z.object({ name: z.string().max(48), protocol: z.enum(['tcp', 'udp']), guestPort: z.number().int().min(1).max(65535), hostPort: z.number().int().min(1).max(65535).optional() }).strict()).max(64),
    volumes: z.array(z.object({ name: z.string().max(48), storageClass: z.string().max(96), sizeGiB: z.number().int().positive(), mountPath: z.string().max(256) }).strict()).max(32),
    backupPolicy: z.object({ required: z.boolean(), maxAgeDays: z.number().int().min(1).max(365).optional(), minimumArchives: z.number().int().min(1).max(100).optional() }).strict().nullable(),
  }).strict(),
  observed: z.object({
    proxmoxVersion: z.string().max(64).nullable(),
    architecture: z.string().max(32).nullable(),
    availableVcpu: z.number().int().min(0).nullable(),
    availableMemoryMiB: z.number().int().min(0).nullable(),
    storageClasses: z.array(z.object({ id: z.string().max(64), type: z.string().max(64).optional(), availableGiB: z.number().min(0) }).strict()).max(20).nullable(),
    bridges: z.array(z.object({ name: z.string().max(64), vlanAware: z.boolean().optional() }).strict()).max(50).nullable(),
    guestIdAvailable: z.boolean().nullable(),
    backupPolicyStatus: z.enum(['compliant', 'non_compliant', 'not_required', 'unknown']),
  }).strict(),
  inventoryDigest: z.string().regex(digestPattern),
  catalogDigest: z.string().regex(digestPattern),
  policyDigest: z.string().regex(digestPattern),
  parameterDigest: z.string().regex(digestPattern),
  integrationEvidenceDigest: z.string().regex(digestPattern),
  integrationEvidence: z.object({
    dns: z.object({
      state: z.enum(['passed', 'blocked', 'unknown']), observedAt: z.string().datetime(), digest: z.string().regex(digestPattern),
      records: z.array(z.object({
        hostname: z.string().min(3).max(253), recordType: z.enum(['A', 'AAAA', 'CNAME']),
        state: z.enum(['passed', 'blocked', 'unknown']), observedAt: z.string().datetime(),
        observedValues: z.array(z.string().max(253)).max(16), minimumTtlSeconds: z.number().int().min(0).nullable(),
      }).strict()).max(32),
    }).strict().nullable(),
    tls: z.object({
      state: z.enum(['passed', 'blocked', 'unknown']), observedAt: z.string().datetime(),
      digest: z.string().regex(digestPattern).nullable(),
      records: z.array(z.object({
        hostname: z.string().min(3).max(253), state: z.enum(['passed', 'blocked', 'unknown']), observedAt: z.string().datetime(),
        address: z.string().max(64).nullable(), protocol: z.string().max(32).nullable(), validTo: z.string().max(64).nullable(),
        fingerprint256: z.string().max(128).nullable(),
        reason: z.enum(['verified', 'invalid-hostname', 'no-address', 'non-public-address', 'certificate-invalid', 'protocol-too-old', 'connection-unavailable', 'address-limit-exceeded']),
      }).strict()).max(32),
    }).strict(),
  }).strict(),
  planDigest: z.string().regex(digestPattern),
  generatedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  checks: z.array(z.object({
    code: z.string().min(1).max(64),
    state: z.enum(['passed', 'blocked', 'unknown']),
    summary: z.string().max(500),
  }).strict()).max(100),
  blockers: z.array(z.string().max(64)).max(100),
  unknowns: z.array(z.string().max(64)).max(100),
  readyForReview: z.boolean(),
  dependencyOrder: z.array(z.string().max(192)).max(1_000),
  dependencyGraph: z.object({
    nodes: z.array(z.string().max(192)).max(1_000),
    edges: z.array(z.object({ from: z.string().max(192), to: z.string().max(192) }).strict()).max(5_000),
    truncated: z.boolean(),
  }).strict().optional(),
  effects: z.array(z.string().max(500)).max(20),
  risks: z.array(z.string().max(500)).max(20),
  rollback: z.array(z.string().max(500)).max(20),
  executionAvailable: z.literal(false),
}).strict()

export type PersistableDeploymentPreview = z.infer<typeof deploymentPreviewSchema>

function assertIdentity(ownerId: string, actorId?: string) {
  if (!Types.ObjectId.isValid(ownerId) || (actorId !== undefined && !Types.ObjectId.isValid(actorId))) {
    throw new Error('Invalid deployment plan identity')
  }
}

function assertFreshness(freshness: ApplicationDeploymentPreviewFreshnessInput) {
  if (![freshness.templateDigest, freshness.catalogDigest, freshness.inventoryDigest, freshness.policyDigest, freshness.parameterDigest].every((value) => digestPattern.test(value))) {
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
  previewInput: unknown,
  freshness: ApplicationDeploymentPreviewFreshnessInput,
  now: Date = new Date(),
) {
  assertIdentity(ownerId, actorId)
  if (!uuidPattern.test(idempotencyKey)) throw new Error('Invalid deployment plan idempotency key')
  const preview = deploymentPreviewSchema.parse(previewInput)
  const generatedAt = Date.parse(preview.generatedAt)
  const expiresAt = Date.parse(preview.expiresAt)
  if (!Number.isFinite(generatedAt) || !Number.isFinite(expiresAt) || expiresAt <= now.getTime()
    || expiresAt <= generatedAt || expiresAt - generatedAt > 5 * 60 * 1000) {
    throw new Error('Invalid deployment preview expiry')
  }
  assertFreshness(freshness)
  if (preview.template.digest !== freshness.templateDigest
    || preview.catalogDigest !== freshness.catalogDigest
    || preview.inventoryDigest !== freshness.inventoryDigest
    || preview.policyDigest !== freshness.policyDigest
    || preview.parameterDigest !== freshness.parameterDigest
    || preview.target.serverId !== freshness.target.serverId
    || preview.target.node !== freshness.target.node
    || preview.target.guestType !== freshness.target.guestType
    || preview.target.guestId !== freshness.target.guestId) {
    throw new Error('Deployment preview target or digest does not match freshness binding')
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
    await appendApplicationDeploymentPlanEvent({ ownerId, planId: String(plan._id), actorId, type: 'preview.created', planDigest: preview.planDigest, occurredAt: now })
    return { plan, reused: false }
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
    const raced = await ApplicationDeploymentPlan.findOne({ ownerId, idempotencyKey }).lean()
    if (!raced || raced.planDigest !== preview.planDigest) throw new Error('Deployment plan idempotency conflict')
    return { plan: raced, reused: true }
  }
}

export async function expireApplicationDeploymentPlans(ownerId: string, now: Date = new Date(), limit = 500) {
  assertIdentity(ownerId)
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000 || !Number.isFinite(now.getTime())) {
    throw new Error('Invalid deployment plan expiry query')
  }
  const expired = await ApplicationDeploymentPlan.find({
    ownerId, status: { $in: ['preview', 'blocked', 'approved'] }, expiresAt: { $lte: now },
  }).select('_id planDigest').sort({ expiresAt: 1, _id: 1 }).limit(limit).lean()
  let changed = 0
  for (const plan of expired) {
    const update = await ApplicationDeploymentPlan.updateOne(
      { _id: plan._id, ownerId, status: { $in: ['preview', 'blocked', 'approved'] }, expiresAt: { $lte: now } },
      { $set: { status: 'expired', staleReasons: ['expired'] } },
    )
    if (update.modifiedCount === 1) {
      changed += 1
      await appendApplicationDeploymentPlanEvent({
        ownerId, planId: String(plan._id), type: 'preview.expired',
        planDigest: plan.planDigest, staleReasons: ['expired'], occurredAt: now,
      })
    }
  }
  return changed
}

export async function getApplicationDeploymentPlan(ownerId: string, planId: string) {
  assertIdentity(ownerId)
  if (!Types.ObjectId.isValid(planId)) throw new Error('Invalid deployment plan ID')
  await expireApplicationDeploymentPlans(ownerId)
  return ApplicationDeploymentPlan.findOne({ _id: planId, ownerId }).select('-ownerId -createdBy -freshness -idempotencyKey -approvedBy -revokedBy').lean()
}

export async function listApplicationDeploymentPlans(ownerId: string, limit = 20) {
  assertIdentity(ownerId)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid deployment plan limit')
  await expireApplicationDeploymentPlans(ownerId)
  return ApplicationDeploymentPlan.find({ ownerId })
    .select('-freshness -ownerId -createdBy -idempotencyKey -approvedBy -revokedBy')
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
  actorId?: string,
) {
  assertIdentity(ownerId)
  if (!Types.ObjectId.isValid(planId)) throw new Error('Invalid deployment plan ID')
  const plan = await ApplicationDeploymentPlan.findOne({ _id: planId, ownerId }).lean()
  if (!plan) return null
  if (plan.status !== 'preview') return { status: plan.status, canApprove: false, staleReasons: plan.staleReasons }
  const result = evaluateApplicationDeploymentPreviewFreshness(plan.freshness, current, now)
  if (!result.canApprove) {
    const status = result.staleReasons.includes('expired') ? 'expired' : 'invalidated'
    const update = await ApplicationDeploymentPlan.updateOne(
      { _id: planId, ownerId, status: 'preview' },
      { $set: { status, staleReasons: result.staleReasons } },
    )
    if (update.modifiedCount === 1) {
      await appendApplicationDeploymentPlanEvent({ ownerId, planId, type: status === 'expired' ? 'preview.expired' : 'preview.invalidated', actorId, planDigest: plan.planDigest, staleReasons: result.staleReasons, occurredAt: now })
    }
  }
  return { ...result, status: result.canApprove ? 'preview' as const : result.staleReasons.includes('expired') ? 'expired' as const : 'invalidated' as const }
}
