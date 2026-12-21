import { createHash } from 'node:crypto'
import { Types } from 'mongoose'
import { ServerConnection } from '../../models/ServerConnection.js'
import { HisOperationPlan } from '../../models/HisOperationPlan.js'
import { hisServices } from './catalog.js'
import { buildHisDependencyPlan } from './dependencies.js'
import { buildHisOperationIntent, hisOperationIntentInputSchema, type HisOperationIntentInput } from './contracts.js'
import { listHisRuntimeEntries } from './runtime-registry.js'
import { fetchHisProxmoxServerInventories } from './proxmox-inventory.js'
import type { HisProxmoxServerInventory } from './inventory.js'
import type { HisRuntimeRegistryEntry } from './runtime.js'

export type HisPreconditionState = 'passed' | 'failed' | 'unknown' | 'acknowledgement-required'
export interface HisPlanPrecondition {
  code: string
  state: HisPreconditionState
  detail: string
}
export interface HisPlanStep {
  index: number
  serviceId: string
  operation: 'install' | 'reconfigure' | 'update' | 'remove' | 'no-op'
  target: { guestType: 'ct' | 'vm'; guestId: number }
  reason: string
}
export interface HisLifecyclePlan {
  schemaVersion: 1
  planId: string
  intentId: string
  serviceId: string
  operation: 'install' | 'reconfigure' | 'update' | 'remove'
  target: { serverId: string; guestType: 'ct' | 'vm'; guestId: number; instanceId: string }
  risk: string
  status: 'reviewable' | 'blocked'
  preconditions: HisPlanPrecondition[]
  steps: HisPlanStep[]
  integrations: Array<{ service: string; requires: string }>
  impacts: string[]
  requiresHumanApproval: true
  requiresSecondConfirmation: boolean
  executionAvailable: false
  generatedAt: string
  expiresAt: string
}

export class HisOrchestrationError extends Error {
  constructor(readonly code: 'invalid' | 'not_found' | 'conflict' | 'blocked' | 'execution_disabled', message: string) {
    super(message)
    this.name = 'HisOrchestrationError'
  }
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
function lifecyclePlanDigest(intent: unknown, plan: HisLifecyclePlan): string {
  const { generatedAt: _generatedAt, expiresAt: _expiresAt, ...stablePlan } = plan
  return digest({ intent, plan: stablePlan })
}
function lockIdentity(serverId: string, guestType: string, guestId: number): string {
  return [serverId, guestType, guestId].join(':')
}
function expectedGuestType(serviceId: string, guestId: number): 'ct' | 'vm' | undefined {
  const service = hisServices.find((item) => item.id === serviceId)
  if (!service) return undefined
  if (service.kind === 'ct' || service.kind === 'vm') return service.kind
  const parent = hisServices.find((item) => (item.kind === 'ct' || item.kind === 'vm') && item.guestId === guestId)
  return parent?.kind === 'ct' || parent?.kind === 'vm' ? parent.kind : undefined
}

export function buildHisLifecyclePlan(input: {
  intent: HisOperationIntentInput
  runtimeEntries: HisRuntimeRegistryEntry[]
  servers: HisProxmoxServerInventory[]
  now?: number
}): HisLifecyclePlan {
  const now = input.now ?? Date.now()
  let intent: ReturnType<typeof buildHisOperationIntent>
  try {
    intent = buildHisOperationIntent(hisOperationIntentInputSchema.parse(input.intent))
  } catch (error) {
    throw new HisOrchestrationError('invalid', error instanceof Error ? error.message : 'Intention HIS non prise en charge.')
  }
  const { target } = intent
  const server = input.servers.find((item) => item.id === target.serverId)
  const runtimeMatches = input.runtimeEntries.filter((entry) =>
    entry.serviceId === intent.serviceId && entry.instanceId === target.instanceId &&
    entry.guest.serverId === target.serverId && entry.guest.id === target.guestId &&
    entry.guest.type === target.guestType,
  )
  const expectedType = expectedGuestType(intent.serviceId, target.guestId)
    ?? (intent.serviceId === 'webapps' && runtimeMatches.length === 1 ? runtimeMatches[0].guest.type : undefined)
  const duplicateTargetIdentity = input.runtimeEntries.filter((entry) => entry.instanceId === target.instanceId && entry.guest.serverId === target.serverId).length > 1
  const guestMatches = server?.guests.filter((guest) =>
    guest.vmid === target.guestId && guest.type === target.guestType,
  ) ?? []
  const inventoryComplete = server?.status === 'online' && (server.expectedNodes === undefined || server.queriedNodes === server.expectedNodes)
  const preconditions: HisPlanPrecondition[] = [
    { code: 'target-owned', state: server ? 'passed' : 'failed', detail: server ? 'Serveur appartenant au compte et inclus dans l’inventaire.' : 'Serveur absent de l’inventaire du compte.' },
    { code: 'guest-type-matches-catalogue', state: expectedType ? (expectedType === target.guestType ? 'passed' : 'failed') : 'unknown', detail: expectedType ? 'Type d’invité cohérent avec le catalogue.' : 'Type d’invité non déterminable depuis le catalogue.' },
    { code: 'inventory-fresh', state: inventoryComplete ? 'passed' : 'unknown', detail: inventoryComplete ? 'Inventaire complet du serveur disponible.' : 'Inventaire partiel, hors ligne ou incomplet.' },
    { code: 'runtime-instance-unambiguous', state: runtimeMatches.length === 1 && !duplicateTargetIdentity ? 'passed' : runtimeMatches.length > 1 || duplicateTargetIdentity ? 'failed' : intent.operation === 'install' ? 'passed' : 'failed', detail: runtimeMatches.length === 1 ? 'Instance runtime exacte et unique.' : intent.operation === 'install' ? 'Nouvelle instance : aucun runtime existant requis.' : 'Instance runtime exacte absente ou ambiguë.' },
    { code: 'dependencies-resolved', state: 'passed', detail: 'Graphe de dépendances validé et ordre de déploiement calculé.' },
  ]
  if (intent.operation === 'install') {
    const service = hisServices.find((item) => item.id === intent.serviceId)!
    const embedded = service.kind === 'embedded'
    if (!embedded) preconditions.push({ code: 'target-capacity-available', state: 'unknown', detail: 'La capacité CPU/RAM/stockage n’est pas encore vérifiée par un collecteur de capacité fiable ; validation manuelle requise avant toute exécution.' })
    const alreadyPresent = runtimeMatches.length > 0
    preconditions.push({
      code: 'target-not-already-present',
      state: inventoryComplete ? alreadyPresent ? 'failed' : embedded ? guestMatches.length === 1 ? 'passed' : 'failed' : guestMatches.length === 0 ? 'passed' : 'failed' : 'unknown',
      detail: embedded
        ? alreadyPresent ? 'Le composant intégré est déjà enregistré.' : guestMatches.length === 1 ? 'Le parent est présent ; le composant n’est pas encore enregistré.' : 'Le parent intégré doit être observé exactement une fois.'
        : guestMatches.length ? 'Un invité existe déjà à cet ID.' : inventoryComplete ? 'Aucun invité correspondant dans l’inventaire complet.' : 'Impossible de vérifier l’absence dans un inventaire incomplet.',
    })
  }
  if (intent.operation === 'remove') {
    preconditions.push({ code: 'backup-reviewed', state: 'acknowledgement-required', detail: 'L’administrateur doit confirmer hors bande qu’une sauvegarde exploitable a été vérifiée.' })
  }
  if (intent.operation === 'update') {
    preconditions.push({ code: 'installed-version-known', state: 'unknown', detail: 'La collecte des versions disponibles et le contrat de mise à jour ne sont pas activés.' })
  }

  let steps: HisPlanStep[] = []
  let integrations: Array<{ service: string; requires: string }> = []
  if (intent.operation === 'install') {
    const dependencyPlan = buildHisDependencyPlan([intent.serviceId])
    integrations = dependencyPlan.integrations.map(({ service, requires }) => ({ service, requires }))
    steps = dependencyPlan.deploymentOrder.map((serviceId, index) => {
      const service = hisServices.find((item) => item.id === serviceId)!
      const stepGuestId = service.guestId ?? target.guestId
      const stepGuestType = service.kind === 'ct' || service.kind === 'vm' ? service.kind : target.guestType
      const present = input.runtimeEntries.some((entry) => entry.serviceId === serviceId && entry.guest.serverId === target.serverId && entry.guest.id === stepGuestId && entry.guest.type === stepGuestType)
      const guestExists = server?.guests.some((guest) => guest.vmid === stepGuestId && guest.type === stepGuestType) ?? false
      const embedded = service.kind === 'embedded'
      if (!present && guestExists && serviceId !== intent.serviceId) {
        preconditions.push({ code: 'dependency-runtime-unverified-' + serviceId, state: 'unknown', detail: 'L’invité de la dépendance existe, mais aucune instance runtime ne confirme le service ; aucune réinstallation automatique ne sera planifiée.' })
      }
      if (!embedded && !present && !guestExists && serviceId !== intent.serviceId) {
        preconditions.push({ code: 'dependency-capacity-available-' + serviceId, state: 'unknown', detail: 'La capacité nécessaire à cette dépendance n’est pas encore vérifiée par un collecteur fiable.' })
      }
      return {
        index: index + 1,
        serviceId,
        operation: present || (!embedded && guestExists) ? 'no-op' : 'install',
        target: { guestType: stepGuestType, guestId: stepGuestId },
        reason: present
          ? 'Instance runtime déjà enregistrée ; aucune action prévue.'
          : embedded
            ? 'Installation du composant intégré dans le parent existant ; aucune VM/CT autonome ne sera créée.'
            : guestExists
              ? 'Invité déjà présent ; état applicatif non vérifié, aucune création ni réinstallation.'
              : 'Dépendance ou service demandé dans l’ordre HIS déclaré.',
      }
    })
  } else {
    steps = [{
      index: 1, serviceId: intent.serviceId, operation: intent.operation,
      target: { guestType: target.guestType, guestId: target.guestId },
      reason: intent.operation === 'remove' ? 'Suppression destructive soumise à double confirmation.' : 'Opération ciblée sur une instance runtime exacte.',
    }]
  }
  const impacts = intent.effects.map((effect) => ({
    'guest-create': 'Création possible d’un invité Proxmox.',
    'guest-modify': 'Modification de la configuration d’un invité.',
    'service-install': 'Installation du service HIS.',
    'service-reconfigure': 'Modification de la configuration applicative.',
    'service-update': 'Mise à jour du service et risque de changement de comportement.',
    'service-remove': 'Suppression du service.',
    'data-delete': 'Suppression potentielle de données ; sauvegarde préalable obligatoire.',
  }[effect]))
  const generatedAt = new Date(now).toISOString()
  const expiresAt = new Date(now + 30 * 60 * 1000).toISOString()
  return {
    schemaVersion: 1, planId: intent.intentId, intentId: intent.intentId,
    serviceId: intent.serviceId, operation: intent.operation, target,
    risk: intent.risk,
    status: preconditions.every((item) => item.state === 'passed' || item.state === 'acknowledgement-required') ? 'reviewable' : 'blocked',
    preconditions, steps, integrations, impacts,
    requiresHumanApproval: true, requiresSecondConfirmation: intent.approval.secondConfirmation,
    executionAvailable: false, generatedAt, expiresAt,
  }
}

export async function createHisOperationPlan(ownerId: string, rawIntent: unknown, idempotencyKey: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new HisOrchestrationError('invalid', 'Compte invalide.')
  if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(idempotencyKey)) throw new HisOrchestrationError('invalid', 'Clé d’idempotence invalide.')
  const parsed = hisOperationIntentInputSchema.safeParse(rawIntent)
  if (!parsed.success) throw new HisOrchestrationError('invalid', 'Intention HIS invalide.')
  const existing = await HisOperationPlan.findOne({ ownerId, idempotencyKey }).lean()
  if (existing) {
    if (JSON.stringify(existing.intent) !== JSON.stringify(parsed.data)) throw new HisOrchestrationError('conflict', 'Cette clé d’idempotence est déjà associée à une autre intention.')
    return existing
  }
  if (parsed.data.target.serverId.length !== 24 || !Types.ObjectId.isValid(parsed.data.target.serverId)) {
    throw new HisOrchestrationError('invalid', 'Identifiant serveur invalide.')
  }
  const owned = await ServerConnection.exists({ _id: parsed.data.target.serverId, ownerId })
  if (!owned) throw new HisOrchestrationError('not_found', 'Serveur Proxmox introuvable pour cet utilisateur.')
  const [runtimeEntries, servers] = await Promise.all([
    listHisRuntimeEntries(ownerId),
    fetchHisProxmoxServerInventories(ownerId),
  ])
  const plan = buildHisLifecyclePlan({ intent: parsed.data, runtimeEntries, servers })
  const planDigest = lifecyclePlanDigest(parsed.data, plan)
  const now = new Date()
  const expiresAt = new Date(now.getTime() + 30 * 60 * 1000)
  try {
    return await HisOperationPlan.create({
      ownerId, serverId: parsed.data.target.serverId,
      intentId: parsed.data.intentId, idempotencyKey, planDigest,
      intent: parsed.data, plan, status: 'pending-approval', expiresAt,
      journal: [{ at: now, actorId: ownerId, event: 'created', detail: 'Plan déterministe créé ; aucune exécution lancée.', digest: planDigest }],
    })
  } catch (error) {
    // Concurrent retries with the same idempotency key return the winning record.
    const duplicate = await HisOperationPlan.findOne({ ownerId, idempotencyKey }).lean()
    if (duplicate) {
      if (JSON.stringify(duplicate.intent) !== JSON.stringify(parsed.data)) throw new HisOrchestrationError('conflict', 'Cette clé d’idempotence est déjà associée à une autre intention.')
      return duplicate
    }
    throw error
  }
}

export async function approveHisOperationPlan(input: {
  ownerId: string; planId: string; planDigest: string; acknowledgeRisks: boolean;
  backupReviewed?: boolean; secondConfirmation?: string;
}) {
  const record = await HisOperationPlan.findOne({ _id: input.planId, ownerId: input.ownerId })
  if (!record) throw new HisOrchestrationError('not_found', 'Plan introuvable.')
  const now = new Date()
  if (record.expiresAt.getTime() <= now.getTime()) throw new HisOrchestrationError('conflict', 'Plan expiré ; il faut recalculer une prévisualisation.')
  if (record.planDigest !== input.planDigest) throw new HisOrchestrationError('conflict', 'Le plan a changé ; approbation refusée.')
  if (record.status !== 'pending-approval') throw new HisOrchestrationError('conflict', 'Ce plan n’est plus en attente d’approbation.')
  const plan = record.plan as HisLifecyclePlan
  const [freshRuntimeEntries, freshServers] = await Promise.all([
    listHisRuntimeEntries(input.ownerId),
    fetchHisProxmoxServerInventories(input.ownerId),
  ])
  const refreshedPlan = buildHisLifecyclePlan({
    intent: record.intent as HisOperationIntentInput,
    runtimeEntries: freshRuntimeEntries,
    servers: freshServers,
  })
  if (lifecyclePlanDigest(record.intent, refreshedPlan) !== record.planDigest) {
    throw new HisOrchestrationError('conflict', 'L’inventaire ou l’état runtime a changé depuis la prévisualisation ; recalcule le plan avant approbation.')
  }
  if (!input.acknowledgeRisks) throw new HisOrchestrationError('blocked', 'La prise de connaissance des risques est obligatoire.')
  const unmet = plan.preconditions.filter((item) =>
    item.state === 'failed' || item.state === 'unknown' ||
    (item.state === 'acknowledgement-required' && !(item.code === 'backup-reviewed' && input.backupReviewed === true)),
  )
  if (unmet.length) throw new HisOrchestrationError('blocked', 'Préconditions non satisfaites : ' + unmet.map((item) => item.code).join(', '))
  if (plan.requiresSecondConfirmation && input.secondConfirmation !== 'REMOVE ' + plan.serviceId) {
    throw new HisOrchestrationError('blocked', 'La seconde confirmation doit reprendre exactement REMOVE et le service ciblé.')
  }
  const lockKey = lockIdentity(record.serverId.toString(), plan.target.guestType, plan.target.guestId)
  try {
    const updated = await HisOperationPlan.findOneAndUpdate(
      { _id: record._id, ownerId: input.ownerId, status: 'pending-approval', planDigest: input.planDigest, expiresAt: { $gt: now }, lockKey: { $exists: false } },
      {
        $set: { status: 'approved', lockKey },
        $push: { journal: { at: now, actorId: new Types.ObjectId(input.ownerId), event: 'approved', detail: 'Approbation humaine liée au digest du plan ; exécution toujours désactivée.', digest: record.planDigest } },
      },
      { new: true, runValidators: true },
    ).lean()
    if (!updated) throw new HisOrchestrationError('conflict', 'Le plan a changé ou a déjà été traité.')
    return updated
  } catch (error) {
    if (error instanceof HisOrchestrationError) throw error
    if ((error as { code?: number }).code === 11000) throw new HisOrchestrationError('conflict', 'Une autre opération approuvée verrouille déjà cette cible.')
    throw error
  }
}

export async function rejectHisOperationPlan(ownerId: string, planId: string) {
  const record = await HisOperationPlan.findOne({ _id: planId, ownerId }).lean()
  if (!record) throw new HisOrchestrationError('not_found', 'Plan introuvable.')
  const now = new Date()
  const updated = await HisOperationPlan.findOneAndUpdate(
    { _id: record._id, ownerId, status: 'pending-approval' },
    { $set: { status: 'rejected' }, $push: { journal: { at: now, actorId: new Types.ObjectId(ownerId), event: 'rejected', detail: 'Plan rejeté par un administrateur ; aucune exécution lancée.', digest: record.planDigest } } },
    { new: true, runValidators: true },
  ).lean()
  if (!updated) throw new HisOrchestrationError('conflict', 'Seul un plan en attente peut être rejeté.')
  return updated
}

export async function cancelHisOperationPlan(ownerId: string, planId: string) {
  const record = await HisOperationPlan.findOne({ _id: planId, ownerId }).lean()
  if (!record) throw new HisOrchestrationError('not_found', 'Plan introuvable.')
  const now = new Date()
  const updated = await HisOperationPlan.findOneAndUpdate(
    { _id: planId, ownerId, status: { $in: ['pending-approval', 'approved'] } },
    {
      $set: { status: 'cancelled' },
      $unset: { lockKey: 1 },
      $push: { journal: { at: now, actorId: new Types.ObjectId(ownerId), event: 'cancelled', detail: 'Plan annulé avant exécution ; verrou libéré.', digest: record.planDigest } },
    },
    { new: true, runValidators: true },
  ).lean()
  if (!updated) throw new HisOrchestrationError('conflict', 'Ce plan ne peut plus être annulé.')
  return updated
}

export async function getHisOperationPlan(ownerId: string, planId: string) {
  if (!Types.ObjectId.isValid(planId)) throw new HisOrchestrationError('invalid', 'Identifiant de plan invalide.')
  const record = await HisOperationPlan.findOne({ _id: planId, ownerId }).lean()
  if (!record) throw new HisOrchestrationError('not_found', 'Plan introuvable.')
  return record
}

export async function requestHisPlanExecution(ownerId: string, planId: string): Promise<never> {
  const record = await HisOperationPlan.findOne({ _id: planId, ownerId }).lean()
  if (!record) throw new HisOrchestrationError('not_found', 'Plan introuvable.')
  const now = new Date()
  await HisOperationPlan.updateOne(
    { _id: record._id, ownerId },
    { $push: { journal: { at: now, actorId: new Types.ObjectId(ownerId), event: 'execution-blocked', detail: 'Tentative refusée : la porte d’exécution reste fermée.', digest: record.planDigest } } },
  )
  throw new HisOrchestrationError('execution_disabled', 'Exécution désactivée : validation préproduction Proxmox, revue sécurité et GO explicite requis.')
}
