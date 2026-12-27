import { isValidObjectId } from 'mongoose'
import { HisMaintenancePlan } from '../../models/HisMaintenancePlan.js'
import { HisVersionObservation } from '../../models/HisVersionObservation.js'
import { HisVersionSourcePolicy } from '../../models/HisVersionSourcePolicy.js'
import { listHisBackupPolicies } from './backup-policies.js'
import { hisServices } from './catalog.js'
import { buildHisMaintenancePlan, HisMaintenancePlanError } from './maintenance-plan.js'
import { fetchHisProxmoxServerInventories } from './proxmox-inventory.js'
import { listHisRuntimeEntries } from './runtime-registry.js'
import { findExactProxmoxGuestNode } from './runtime-proxmox.js'

export type HisMaintenanceRequest = { instanceId: string; sourceKind: string; sourceId: string }

const PLAN_LIFETIME_MS = 24 * 60 * 60 * 1000

/** Rebuild the plan from the evidence that exists now, never from anything the client sends. */
async function currentPlan(ownerId: string, request: HisMaintenanceRequest, now: Date) {
  const entries = (await listHisRuntimeEntries(ownerId)).filter((item) => item.instanceId === request.instanceId)
  if (entries.length !== 1) throw new HisMaintenancePlanError('not_found', 'Instance runtime absente ou ambiguë.')
  const entry = entries[0]!
  const service = hisServices.find((item) => item.id === entry.serviceId)
  if (!service) throw new HisMaintenancePlanError('not_found', 'Service hors catalogue.')
  const source = { ownerId, serviceId: service.id, sourceKind: request.sourceKind, sourceId: request.sourceId }
  const [servers, observation, sourcePolicy, policies] = await Promise.all([
    fetchHisProxmoxServerInventories(ownerId),
    HisVersionObservation.findOne(source).lean() as Promise<any>,
    HisVersionSourcePolicy.findOne(source).lean() as Promise<any>,
    listHisBackupPolicies(ownerId) as Promise<any[]>,
  ])
  return buildHisMaintenancePlan({
    service,
    entry,
    node: findExactProxmoxGuestNode(entry, servers),
    // A removed or disabled source withdraws its evidence; its freshness rule is part of the digest.
    available: observation?.value && sourcePolicy?.enabled ? {
      value: observation.value, source: 'github-release', status: observation.status,
      observedAt: new Date(observation.observedAt).toISOString(), maxAgeSeconds: sourcePolicy.maxAgeSeconds,
      sourceKind: observation.sourceKind, sourceId: observation.sourceId,
    } : undefined,
    backupPolicy: policies.find((policy) => policy.serviceId === service.id),
  }, now)
}

export async function createHisMaintenancePlan(ownerId: string, request: HisMaintenanceRequest, now = new Date()) {
  const { content, digest } = await currentPlan(ownerId, request, now)
  return HisMaintenancePlan.findOneAndUpdate(
    { ownerId, digest },
    { $setOnInsert: { ownerId, digest, request, content, state: 'draft', expiresAt: new Date(now.getTime() + PLAN_LIFETIME_MS) } },
    { upsert: true, new: true, runValidators: true },
  ).select('-ownerId').lean()
}

export async function listHisMaintenancePlans(ownerId: string, now = new Date()) {
  return HisMaintenancePlan.find({ ownerId, expiresAt: { $gt: now } }).select('-ownerId').sort({ createdAt: -1 }).limit(50).lean()
}

/** Approval is bound to the digest; any change of version, inventory or policy invalidates the draft. */
export async function approveHisMaintenancePlan(ownerId: string, planId: string, digest: string, now = new Date()) {
  if (!isValidObjectId(planId)) throw new HisMaintenancePlanError('invalid', 'Identifiant de plan invalide.')
  const plan = await HisMaintenancePlan.findOne({ _id: planId, ownerId }).lean() as any
  if (!plan) throw new HisMaintenancePlanError('not_found', 'Plan introuvable.')
  if (plan.digest !== digest || plan.state !== 'draft' || new Date(plan.expiresAt) <= now) {
    throw new HisMaintenancePlanError('conflict', 'Ce plan n’est plus approuvable ; recalculez-le.')
  }
  const invalidate = () => HisMaintenancePlan.updateOne({ _id: planId, ownerId, state: 'draft' }, { $set: { state: 'invalidated' } })
  let current: Awaited<ReturnType<typeof currentPlan>>
  try {
    current = await currentPlan(ownerId, plan.request, now)
  } catch (error) {
    if (!(error instanceof HisMaintenancePlanError)) throw error
    await invalidate()
    throw new HisMaintenancePlanError('conflict', error.message)
  }
  if (current.digest !== plan.digest) {
    await invalidate()
    throw new HisMaintenancePlanError('conflict', 'Les preuves ont changé ; recalculez le plan.')
  }
  if (current.content.preconditions.some((item) => !item.met)) {
    throw new HisMaintenancePlanError('conflict', 'Des préconditions ne sont pas remplies.')
  }
  const approved = await HisMaintenancePlan.findOneAndUpdate(
    { _id: planId, ownerId, state: 'draft', digest },
    { $set: { state: 'approved', approvedBy: ownerId, approvedAt: now } },
    { new: true },
  ).select('-ownerId').lean()
  if (!approved) throw new HisMaintenancePlanError('conflict', 'Ce plan a déjà été traité.')
  return approved
}
