import { createHash } from 'node:crypto'
import { Types } from 'mongoose'
import { HisOperationPlan } from '../../models/HisOperationPlan.js'
import { HisPostconditionReceipt } from '../../models/HisPostconditionReceipt.js'
import { listHisRuntimeEntries } from './runtime-registry.js'
import { fetchHisProxmoxServerInventories } from './proxmox-inventory.js'
import { resolveHisRuntimeState, type HisRuntimeRegistryEntry } from './runtime.js'
import type { HisProxmoxServerInventory } from './inventory.js'

export type ReconciliationDecision = 'confirmed-applied' | 'confirmed-not-applied' | 'still-ambiguous'
export type PostconditionState = 'passed' | 'failed' | 'unknown'

export class HisReconciliationError extends Error {
  constructor(readonly code: 'invalid' | 'not_found' | 'conflict' | 'blocked', message: string) {
    super(message)
    this.name = 'HisReconciliationError'
  }
}

interface PlanIntent {
  serviceId: string
  operation: 'install' | 'reconfigure' | 'update' | 'remove'
  target: { serverId: string; guestType: 'ct' | 'vm'; guestId: number; instanceId: string }
}
interface PlanRecord {
  _id: Types.ObjectId
  ownerId: Types.ObjectId
  planDigest: string
  status: string
  lockKey?: string
  intent: PlanIntent
}

function targetIdentity(target: PlanIntent['target']): string {
  return [target.serverId, target.guestType, target.guestId, target.instanceId].join(':')
}

function validateEvidence(evidenceRef: string, summary: string): void {
  if (!/^(ticket|change|incident):[A-Z0-9._-]{3,64}$/.test(evidenceRef)) {
    throw new HisReconciliationError('invalid', 'La référence doit être de la forme ticket:ID, change:ID ou incident:ID.')
  }
  if (summary.trim().length < 12 || summary.length > 500 || /[\r\n]/.test(summary) ||
      /-----BEGIN|Bearer\s|(?:token|secret|password)\s*[:=]/i.test(summary)) {
    throw new HisReconciliationError('invalid', 'Le résumé de preuve doit être une ligne de 12 à 500 caractères et ne contenir aucun secret.')
  }
}

export function buildHisPostconditionReceipt(input: {
  plan: PlanRecord
  runtimeEntries: HisRuntimeRegistryEntry[]
  servers: HisProxmoxServerInventory[]
  now?: number
}) {
  const now = input.now ?? Date.now()
  const { serviceId, operation, target } = input.plan.intent
  const matchingServers = input.servers.filter(server => server.id === target.serverId)
  const server = matchingServers.length === 1 ? matchingServers[0] : undefined
  const inventoryComplete = Boolean(server && server.status === 'online' &&
    (server.expectedNodes === undefined || server.queriedNodes === server.expectedNodes))
  const guestMatches = server?.guests.filter(guest =>
    guest.serverId === target.serverId && guest.type === target.guestType && guest.vmid === target.guestId,
  ) ?? []
  const runtimeMatches = input.runtimeEntries.filter(entry =>
    entry.serviceId === serviceId && entry.instanceId === target.instanceId &&
    entry.guest.serverId === target.serverId && entry.guest.type === target.guestType &&
    entry.guest.id === target.guestId,
  )
  const duplicateIdentityCount = input.runtimeEntries.filter(entry =>
    entry.instanceId === target.instanceId && entry.guest.serverId === target.serverId,
  ).length

  const checks: Array<{ code: string; state: PostconditionState; detail: string }> = [
    {
      code: 'target-server-inventory-complete',
      state: inventoryComplete ? 'passed' : 'unknown',
      detail: inventoryComplete ? 'Le serveur cible répond et son inventaire de nœuds est complet.' : 'Le serveur ou son inventaire n’est pas suffisamment complet pour prouver un état négatif.',
    },
    {
      code: 'target-guest-present',
      state: guestMatches.length === 1 && server?.status === 'online'
        ? 'passed'
        : guestMatches.length > 1 ? 'failed' : inventoryComplete ? 'failed' : 'unknown',
      detail: guestMatches.length === 1 ? 'Un invité exact correspond au serveur, au type et à l’identifiant attendus.'
        : guestMatches.length > 1 ? 'Plusieurs invités correspondent à la même identité cible.'
          : inventoryComplete ? 'L’invité cible est absent de l’inventaire complet.' : 'L’absence de l’invité ne peut pas être prouvée.',
    },
    {
      code: 'runtime-instance-exact',
      state: runtimeMatches.length === 1 && duplicateIdentityCount === 1 ? 'passed'
        : runtimeMatches.length > 1 || duplicateIdentityCount > 1 ? 'failed' : 'unknown',
      detail: runtimeMatches.length === 1 && duplicateIdentityCount === 1 ? 'Une seule instance runtime correspond exactement à la cible.'
        : runtimeMatches.length > 1 || duplicateIdentityCount > 1 ? 'L’identité runtime est dupliquée ou ambiguë.'
          : 'Aucune instance runtime exacte ne confirme le service.',
    },
  ]

  if (operation === 'install' && runtimeMatches.length === 1 && duplicateIdentityCount === 1) {
    const state = resolveHisRuntimeState(runtimeMatches[0], now)
    checks.push({
      code: 'service-health-fresh',
      state: state.service.freshness !== 'fresh' ? 'unknown' : state.service.state === 'healthy' ? 'passed' : state.service.state === 'unknown' ? 'unknown' : 'failed',
      detail: state.service.freshness !== 'fresh' ? 'La dernière observation applicative est absente ou périmée.'
        : state.service.state === 'healthy' ? 'Le service applicatif est observé sainement avec une preuve fraîche.'
          : 'Le service applicatif n’est pas observé dans un état sain.',
    })
    checks.push({
      code: 'operation-postcondition-supported',
      state: 'passed',
      detail: 'Le contrat V1 sait vérifier une installation par identité exacte et état applicatif sain.',
    })
  } else {
    checks.push({
      code: 'operation-postcondition-supported',
      state: 'unknown',
      detail: 'Aucune postcondition spécifique fiable n’est encore définie pour cette opération ; aucune réussite ne sera inférée.',
    })
  }

  const result: PostconditionState = checks.some(check => check.state === 'failed')
    ? 'failed'
    : checks.every(check => check.state === 'passed') ? 'passed' : 'unknown'
  const observedAt = new Date(now)
  const payload = {
    schemaVersion: 1,
    serviceId,
    operation,
    planDigest: input.plan.planDigest,
    target: { serverId: target.serverId, guestType: target.guestType, guestId: target.guestId, instanceId: target.instanceId },
    observedAt: observedAt.toISOString(),
    result,
    checks,
    source: 'proxmox-inventory+his-runtime' as const,
  }
  const evidenceDigest = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  return {
    ...payload,
    target: { ...payload.target, serverId: new Types.ObjectId(target.serverId) },
    observedAt,
    evidenceDigest,
  }
}

export async function markHisPlanAmbiguous(input: {
  ownerId: string
  planId: string
  confirmation: string
  evidenceRef: string
  summary: string
}) {
  if (!Types.ObjectId.isValid(input.ownerId) || !Types.ObjectId.isValid(input.planId)) {
    throw new HisReconciliationError('invalid', 'Identifiant de compte ou de plan invalide.')
  }
  validateEvidence(input.evidenceRef, input.summary)
  const record = await HisOperationPlan.findOne({ _id: input.planId, ownerId: input.ownerId }) as unknown as PlanRecord | null
  if (!record) throw new HisReconciliationError('not_found', 'Plan introuvable.')
  if (record.status !== 'approved' || !record.lockKey) throw new HisReconciliationError('conflict', 'Seul un plan approuvé et verrouillé peut être marqué ambigu.')
  if (input.confirmation !== 'AMBIGUOUS ' + record.intent.serviceId) {
    throw new HisReconciliationError('blocked', 'La confirmation doit reprendre exactement AMBIGUOUS et le service ciblé.')
  }
  const now = new Date()
  const updated = await HisOperationPlan.findOneAndUpdate(
    { _id: input.planId, ownerId: input.ownerId, status: 'approved', lockKey: record.lockKey },
    {
      $set: { status: 'execution-ambiguous', expiresAt: new Date('9999-12-31T23:59:59.999Z') },
      $push: { journal: { at: now, actorId: new Types.ObjectId(input.ownerId), event: 'execution-ambiguous', detail: 'État ambigu déclaré manuellement ; verrou conservé. Référence: ' + input.evidenceRef, digest: record.planDigest } },
    },
    { new: true, runValidators: true },
  ).lean()
  if (!updated) throw new HisReconciliationError('conflict', 'Le plan a changé pendant la déclaration de l’état ambigu.')
  return updated
}

export async function createHisPostconditionReceipt(ownerId: string, planId: string) {
  if (!Types.ObjectId.isValid(ownerId) || !Types.ObjectId.isValid(planId)) {
    throw new HisReconciliationError('invalid', 'Identifiant de compte ou de plan invalide.')
  }
  const plan = await HisOperationPlan.findOne({ _id: planId, ownerId }).lean()
  if (!plan) throw new HisReconciliationError('not_found', 'Plan introuvable.')
  if (plan.status !== 'execution-ambiguous') throw new HisReconciliationError('conflict', 'Une preuve de postcondition ne peut être générée que pour un plan ambigu.')
  const [runtimeEntries, servers] = await Promise.all([
    listHisRuntimeEntries(ownerId),
    fetchHisProxmoxServerInventories(ownerId),
  ])
  const receipt = buildHisPostconditionReceipt({
    plan: plan as unknown as PlanRecord,
    runtimeEntries,
    servers,
  })
  return HisPostconditionReceipt.create({
    ownerId,
    planId,
    ...receipt,
  })
}

export async function reconcileHisOperationPlan(input: {
  ownerId: string
  planId: string
  decision: ReconciliationDecision
  evidenceRef: string
  summary: string
}) {
  if (!Types.ObjectId.isValid(input.ownerId) || !Types.ObjectId.isValid(input.planId)) {
    throw new HisReconciliationError('invalid', 'Identifiant de compte ou de plan invalide.')
  }
  validateEvidence(input.evidenceRef, input.summary)
  const record = await HisOperationPlan.findOne({ _id: input.planId, ownerId: input.ownerId }) as unknown as PlanRecord | null
  if (!record) throw new HisReconciliationError('not_found', 'Plan introuvable.')
  if (record.status !== 'execution-ambiguous' || !record.lockKey) {
    throw new HisReconciliationError('conflict', 'Seul un plan ambigu dont la cible reste verrouillée peut être réconcilié.')
  }

  let receiptId: Types.ObjectId | null = null
  if (input.decision === 'confirmed-applied') {
    if (record.intent.operation !== 'install') {
      throw new HisReconciliationError('blocked', 'La preuve V1 ne confirme que les installations ; cette opération reste ambiguë.')
    }
    const receipt = await HisPostconditionReceipt.findOne({
      ownerId: input.ownerId, planId: input.planId, planDigest: record.planDigest, result: 'passed',
    }).sort({ observedAt: -1 }).lean()
    if (!receipt || receipt.target.serverId.toString() !== record.intent.target.serverId ||
        receipt.target.guestType !== record.intent.target.guestType ||
        receipt.target.guestId !== record.intent.target.guestId ||
        receipt.target.instanceId !== record.intent.target.instanceId) {
      throw new HisReconciliationError('blocked', 'Aucun reçu de postcondition V1 frais et exact ne confirme l’installation.')
    }
    receiptId = receipt._id
  }

  const now = new Date()
  const finalStatus = input.decision === 'confirmed-applied' ? 'reconciled-applied'
    : input.decision === 'confirmed-not-applied' ? 'reconciled-not-applied' : 'execution-ambiguous'
  const filter = {
    _id: input.planId,
    ownerId: input.ownerId,
    status: 'execution-ambiguous',
    lockKey: record.lockKey,
    planDigest: record.planDigest,
  }
  const reconciliation = {
    at: now,
    actorId: new Types.ObjectId(input.ownerId),
    decision: input.decision,
    evidenceRef: input.evidenceRef,
    summary: input.summary,
    planDigest: record.planDigest,
    targetIdentity: targetIdentity(record.intent.target),
    receiptId,
  }
  const journal = {
    at: now,
    actorId: new Types.ObjectId(input.ownerId),
    event: 'reconciliation-recorded',
    detail: 'Décision ' + input.decision + ' enregistrée avec référence ' + input.evidenceRef + '.',
    digest: record.planDigest,
  }
  const updated = input.decision === 'still-ambiguous'
    ? await HisOperationPlan.findOneAndUpdate(
        filter,
        { $push: { reconciliations: reconciliation, journal } },
        { new: true, runValidators: true },
      ).lean()
    : await HisOperationPlan.findOneAndUpdate(
        filter,
        {
          $set: {
            status: input.decision === 'confirmed-applied' ? 'reconciled-applied' : 'reconciled-not-applied',
            expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60_000),
          },
          $unset: { lockKey: 1 },
          $push: { reconciliations: reconciliation, journal },
        },
        { new: true, runValidators: true },
      ).lean()
  if (!updated) throw new HisReconciliationError('conflict', 'Le plan a changé pendant la réconciliation.')
  return updated
}

export async function listHisPostconditionReceipts(ownerId: string, planId: string) {
  if (!Types.ObjectId.isValid(ownerId) || !Types.ObjectId.isValid(planId)) {
    throw new HisReconciliationError('invalid', 'Identifiant de compte ou de plan invalide.')
  }
  const ownedPlan = await HisOperationPlan.exists({ _id: planId, ownerId })
  if (!ownedPlan) throw new HisReconciliationError('not_found', 'Plan introuvable.')
  return HisPostconditionReceipt.find({ ownerId, planId })
    .sort({ observedAt: -1 })
    .limit(20)
    .lean()
}
