import { Router } from 'express'
import { env } from '../config/env.js'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { listHisVersionObservations, listHisVersionSourcePolicies, saveHisVersionSourcePolicy, syncHisVersionSource, HisVersionSourceSyncError } from '../services/his/version-source-sync.js'
import { hisServices } from '../services/his/catalog.js'
import { HisDependencyError } from '../services/his/dependencies.js'
import { simulateHisInstallSelection } from '../services/his/simulation.js'
import { listHisRuntimeEntries } from '../services/his/runtime-registry.js'
import { fetchHisProxmoxServerInventories } from '../services/his/proxmox-inventory.js'
import { applyProxmoxGuestObservations, findExactProxmoxGuestNode } from '../services/his/runtime-proxmox.js'
import { discoverEmbeddedHisComponents } from '../services/his/runtime-discovery.js'
import { reconcileHisInventory } from '../services/his/inventory.js'
import { findDuplicateHisRuntimeInstances, resolveHisRuntimeState } from '../services/his/runtime.js'
import { listHisReconciliationRecords, recordHisReconciliationDecision } from '../services/his/reconciliation-records.js'
import { reconcilePersistedSignedAdapterReceipt } from '../services/his/signed-receipt-reconciliation.js'
import { activateHisAdapterTrustKey, emergencyRevokeHisAdapterInstance, listHisAdapterTrustKeys, registerHisAdapterTrustKey, revokeHisAdapterTrustKey, HisAdapterTrustKeyError } from '../services/his/adapter-trust-keys.js'
import { HIS_AGENT_PREPROD_REQUIRED_CHECKS, HisAgentPreprodError, approveHisAgentPreprodAttestation, listHisAgentPreprodAttestations, rejectHisAgentPreprodAttestation, revokeHisAgentPreprodAttestation, submitHisAgentPreprodAttestation } from '../services/his/preprod-attestations.js'
import { acknowledgeHisOperatorFinding, hisOperatorReviewInputSchema, listHisOperatorReviews } from '../services/his/operator-reviews.js'
import { hisOperatorChangeReviewInputSchema, listHisOperatorChangeReviews, saveHisOperatorChangeReview } from '../services/his/operator-change-reviews.js'
import { createHisOperatorChangePlanDraft, decideHisOperatorChangePlanDraft, HisOperatorChangePlanDraftError, listHisOperatorChangePlanDrafts } from '../services/his/operator-change-plan-drafts.js'
import { listHisStatusObservations, recordHisStatusObservation } from '../services/his/status-history.js'
import { buildServerInventorySignals, buildStatusObservationSignals, feedHisAttention } from '../services/his/attention-feed.js'
import { hisBackupPolicyInputSchema, listHisBackupPolicies, saveHisBackupPolicy } from '../services/his/backup-policies.js'
import { approveHisOperationPlan, cancelHisOperationPlan, createHisOperationPlan, getHisOperationPlan, HisOrchestrationError, rejectHisOperationPlan, requestHisPlanExecution } from '../services/his/orchestration.js'
import {
  getHisAgentStatus,
  getHisStatusJob,
  getHisSwagPreflightOperation,
  submitHisSwagPreflight,
  HisAgentClientError,
  hisStatusServiceIdSchema,
  submitHisStatusJob,
} from '../services/his/client.js'

export const hisRouter = Router()
hisRouter.use(requireAuth)

const hisPlanRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128),
  intent: z.unknown().refine((value) => value !== undefined),
}).strict()
const hisPreflightTargetSchema = z.object({
  serverId: z.string().regex(/^[a-f0-9]{24}$/),
  guestType: z.literal('ct'),
  guestId: z.number().int().min(1).max(999999999),
  instanceId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
}).strict()
const hisSwagPreflightPlanSchema = z.object({
  serviceId: z.literal('swag'),
  operation: z.literal('reconfigure'),
  target: hisPreflightTargetSchema,
}).passthrough()

const hisApprovalSchema = z.object({
  planDigest: z.string().regex(/^[a-f0-9]{64}$/),
  acknowledgeRisks: z.literal(true),
  backupReviewed: z.boolean().optional(),
  secondConfirmation: z.string().max(128).optional(),
}).strict()

const hisSimulationSchema = z.object({
  selected: z.array(z.string().min(1).max(64)).min(1).max(50),
  options: z.object({
    mapsAuth: z.enum(['none', 'basic', 'authelia', 'auto']).optional(),
    authEnabled: z.boolean().optional(),
    dnsEnabled: z.boolean().optional(),
    dnsForWireguard: z.boolean().optional(),
  }).strict().optional(),
}).strict()

// Preview only: authenticated users may plan, but no operation is queued or run.
hisRouter.post('/simulate', asyncHandler(async (req, res) => {
  const parsed = hisSimulationSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Paramètres de simulation HIS invalides.', issues: parsed.error.issues })
    return
  }

  try {
    const simulation = simulateHisInstallSelection(parsed.data.selected, parsed.data.options)
    res.setHeader('Cache-Control', 'no-store')
    res.json(simulation)
  } catch (error) {
    if (error instanceof HisDependencyError) {
      res.status(400).json({ error: error.message })
      return
    }
    throw error
  }
}))

// Lifecycle planning persists a digest-bound preview only; it never queues work.
hisRouter.post('/plans', asyncHandler(async (req, res) => {
  const parsed = hisPlanRequestSchema.safeParse(req.body)
  if (!parsed.success || !req.session.userId) {
    res.status(400).json({ error: 'Requête de planification HIS invalide.' })
    return
  }
  try {
    const plan = await createHisOperationPlan(req.session.userId, parsed.data.intent, parsed.data.idempotencyKey)
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ plan })
  } catch (error) {
    if (error instanceof HisOrchestrationError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'invalid' ? 400 : error.code === 'conflict' ? 409 : 422
      res.status(status).json({ error: error.message })
      return
    }
    throw error
  }
}))

hisRouter.get('/plans/:planId', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  try {
    const plan = await getHisOperationPlan(req.session.userId, req.params.planId)
    res.setHeader('Cache-Control', 'no-store')
    res.json({ plan })
  } catch (error) {
    if (error instanceof HisOrchestrationError) {
      res.status(error.code === 'not_found' ? 404 : 400).json({ error: error.message })
      return
    }
    throw error
  }
}))

hisRouter.post('/plans/:planId/approve', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = hisApprovalSchema.safeParse(req.body)
  if (!parsed.success || !req.session.userId) { res.status(400).json({ error: 'Approbation HIS invalide.' }); return }
  try {
    const plan = await approveHisOperationPlan({ ownerId: req.session.userId, planId: req.params.planId, ...parsed.data })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ plan, executionAvailable: false })
  } catch (error) {
    if (error instanceof HisOrchestrationError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'conflict' ? 409 : error.code === 'blocked' ? 422 : 400
      res.status(status).json({ error: error.message })
      return
    }
    throw error
  }
}))

// Dedicated SWAG preflight: signed, target-bound and read-only; never executes the plan.
hisRouter.post('/plans/:planId/preflight', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId || (req.body !== undefined && (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length > 0))) {
    res.status(400).json({ error: 'Requête de préflight HIS invalide.' })
    return
  }
  try {
    const plan = await getHisOperationPlan(req.session.userId, req.params.planId)
    if (plan.status !== 'approved') {
      res.status(409).json({ error: 'Le plan doit être approuvé avant le préflight.' })
      return
    }
    const parsedPlan = hisSwagPreflightPlanSchema.safeParse(plan.plan)
    if (!parsedPlan.success) {
      res.status(422).json({ error: 'Seul le préflight SWAG/reconfigure est disponible.' })
      return
    }
    const operation = await submitHisSwagPreflight({
      planId: String(plan._id),
      planDigest: plan.planDigest,
      target: parsedPlan.data.target,
    })
    await recordAuditEvent(req, {
      action: 'his.preflight.request',
      targetType: 'service',
      targetId: 'swag',
      targetLabel: 'SWAG',
      details: { planId: String(plan._id), operation: 'reconfigure', operationId: operation.operationId, planDigest: plan.planDigest },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(['preflight_passed', 'failed', 'cancelled', 'expired'].includes(operation.status) ? 200 : 202)
      .json({ operation, executionAvailable: false })
  } catch (error) {
    if (error instanceof HisOrchestrationError) {
      res.status(error.code === 'not_found' ? 404 : error.code === 'invalid' ? 400 : 409).json({ error: error.message })
      return
    }
    const status = error instanceof HisAgentClientError
      ? error.code === 'not_configured' ? 503 : error.code === 'rejected' ? 422 : 502
      : 502
    res.status(status).json({ error: error instanceof HisAgentClientError ? error.message : 'Préflight HIS impossible.' })
  }
}))

hisRouter.get('/plans/:planId/preflight/:operationId', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  try {
    const plan = await getHisOperationPlan(req.session.userId, req.params.planId)
    if (!hisSwagPreflightPlanSchema.safeParse(plan.plan).success) {
      res.status(422).json({ error: 'Plan non compatible avec le préflight SWAG.' })
      return
    }
    const operation = await getHisSwagPreflightOperation(req.params.operationId, {
      planId: String(plan._id),
      planDigest: plan.planDigest,
    })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ operation, executionAvailable: false })
  } catch (error) {
    if (error instanceof HisOrchestrationError) {
      res.status(error.code === 'not_found' ? 404 : 400).json({ error: error.message })
      return
    }
    const status = error instanceof HisAgentClientError
      ? error.code === 'not_configured' ? 503 : error.code === 'rejected' ? 404 : 502
      : 502
    res.status(status).json({ error: error instanceof HisAgentClientError ? error.message : 'Préflight HIS introuvable.' })
  }
}))

hisRouter.post('/plans/:planId/reject', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId || (req.body !== undefined && (req.body === null || typeof req.body !== 'object' || Object.keys(req.body).length !== 0))) {
    res.status(400).json({ error: 'Requête de rejet invalide.' }); return
  }
  try {
    const plan = await rejectHisOperationPlan(req.session.userId, req.params.planId)
    res.setHeader('Cache-Control', 'no-store')
    res.json({ plan })
  } catch (error) {
    if (error instanceof HisOrchestrationError) {
      res.status(error.code === 'not_found' ? 404 : 409).json({ error: error.message })
      return
    }
    throw error
  }
}))

hisRouter.post('/plans/:planId/cancel', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId || req.body === null || typeof req.body !== 'object' || Object.keys(req.body).length !== 0) {
    res.status(400).json({ error: 'Requête d’annulation invalide.' }); return
  }
  try {
    const plan = await cancelHisOperationPlan(req.session.userId, req.params.planId)
    res.setHeader('Cache-Control', 'no-store')
    res.json({ plan })
  } catch (error) {
    if (error instanceof HisOrchestrationError) {
      res.status(error.code === 'not_found' ? 404 : 409).json({ error: error.message })
      return
    }
    throw error
  }
}))

// Explicit fixed route, permanently fail-closed until a separately reviewed gate.
hisRouter.post('/plans/:planId/execute', requireAdmin, asyncHandler(async (req, res) => {
  try { await requestHisPlanExecution(req.session.userId!, req.params.planId) } catch (error) {
    if (error instanceof HisOrchestrationError && error.code === 'execution_disabled') {
      res.status(423).json({ error: error.message, executionAvailable: false })
      return
    }
    if (error instanceof HisOrchestrationError && error.code === 'not_found') {
      res.status(404).json({ error: error.message })
      return
    }
    throw error
  }
}))

hisRouter.post('/plans/:planId/resume', requireAdmin, asyncHandler(async (_req, res) => {
  res.status(423).json({ error: 'Reprise désactivée : aucune exécution distante n’est activée.', executionAvailable: false })
}))

// Human reconciliation is owner-scoped; only administrators may submit a decision.
hisRouter.post('/reconciliations/signed-receipt', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({
    planId: z.string().regex(/^[a-f0-9]{24}$/),
    receiptId: z.string().uuid(),
    decision: z.enum(['confirm-no-effect', 'confirm-completed', 'keep-ambiguous']),
  }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Paramètres de réconciliation du reçu signé invalides.' }); return }
  try {
    const record = await reconcilePersistedSignedAdapterReceipt({ ownerId: req.session.userId, actorId: req.session.userId, ...parsed.data })
    await recordAuditEvent(req, {
      action: 'his.operator.reconciliation.signed', targetType: 'service', targetId: parsed.data.planId,
      targetLabel: 'Réconciliation HIS par reçu signé',
      details: { receiptId: parsed.data.receiptId, decision: parsed.data.decision, planDigest: record.planDigest },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ record })
  } catch (error) {
    if (error instanceof HisOrchestrationError) {
      res.status(error.code === 'invalid' ? 400 : error.code === 'not_found' ? 404 : error.code === 'conflict' ? 409 : 422).json({ error: error.message })
      return
    }
    throw error
  }
}))
hisRouter.get('/plans/:planId/reconciliation', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  try {
    const records = await listHisReconciliationRecords(req.session.userId, req.params.planId)
    res.setHeader('Cache-Control', 'no-store')
    res.json({ records })
  } catch (error) {
    if (error instanceof HisOrchestrationError) { res.status(error.code === 'not_found' ? 404 : 400).json({ error: error.message }); return }
    throw error
  }
}))

hisRouter.post('/plans/:planId/reconciliation', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = z.object({ receipt: z.unknown(), decision: z.enum(['confirm-no-effect', 'confirm-completed', 'keep-ambiguous']) }).strict().safeParse(req.body)
  if (!parsed.success || !req.session.userId) { res.status(400).json({ error: 'Décision de réconciliation invalide.' }); return }
  try {
    const record = await recordHisReconciliationDecision({ ownerId: req.session.userId, actorId: req.session.userId, planId: req.params.planId, ...parsed.data })
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ record, executionAvailable: false })
  } catch (error) {
    if (error instanceof HisOrchestrationError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'invalid' ? 400 : error.code === 'conflict' ? 409 : 422
      res.status(status).json({ error: error.message })
      return
    }
    throw error
  }
}))

// The catalogue stays descriptive. Only the read-only status API can be
// activated through mTLS; install/reconfigure/remove remain unavailable.
hisRouter.get('/services', asyncHandler(async (_req, res) => {
  const agent = await getHisAgentStatus()
  res.setHeader('Cache-Control', 'no-store')
  res.json({
    executionReady: false,
    executionMessage: 'Les opérations d’installation, configuration et suppression restent désactivées.',
    statusReady: agent.available,
    statusMessage: agent.available
      ? 'Agent HIS joignable en mTLS ; seules les sondes de statut sont autorisées.'
      : 'Agent HIS indisponible ou non configuré.',
    agent,
    services: hisServices,
  })
}))

// Runtime evidence is scoped to the authenticated owner. Guest, service and
// version states are resolved independently; no infrastructure state is inferred.
hisRouter.get('/runtime', asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) {
    res.status(401).json({ error: 'Authentification requise.' })
    return
  }
  const entries = await listHisRuntimeEntries(ownerId)
  const servers = await fetchHisProxmoxServerInventories(ownerId)
  const observedEntries = applyProxmoxGuestObservations(entries, servers)
  feedHisAttention(ownerId, buildServerInventorySignals(servers))
  const duplicateInstanceIds = findDuplicateHisRuntimeInstances(entries)
  res.setHeader('Cache-Control', 'no-store')
  res.json({
    generatedAt: new Date().toISOString(),
    coverage: {
      status: servers.length === 0 ? 'unavailable' : servers.every((server) => server.status === 'online') ? 'complete' : 'partial',
      servers: servers.map((server) => ({
        serverId: server.id,
        serverName: server.name,
        status: server.status,
        ...(server.expectedNodes !== undefined ? { expectedNodes: server.expectedNodes } : {}),
        ...(server.queriedNodes !== undefined ? { queriedNodes: server.queriedNodes } : {}),
        ...(server.observedAt ? { observedAt: server.observedAt } : {}),
        ...(server.error ? { reason: server.error } : {}),
      })),
    },
    embeddedComponents: discoverEmbeddedHisComponents(hisServices, entries, servers),
    entries: observedEntries.map((entry) => {
      const node = findExactProxmoxGuestNode(entry, servers)
      return {
        ...entry,
        guest: { ...entry.guest, ...(node ? { node } : {}) },
        state: resolveHisRuntimeState(entry),
      }
    }),
    duplicateInstanceIds,
  })
}))

/**
 * Read-only reconciliation between the HIS catalogue and Proxmox
 * guests. Guest presence is infrastructure evidence, not proof of
 * service installation, health, or version.
 */
hisRouter.get('/inventory', asyncHandler(async (req, res) => {
  const servers = await fetchHisProxmoxServerInventories(req.session.userId ?? '')

  feedHisAttention(req.session.userId, buildServerInventorySignals(servers))
  const inventory = reconcileHisInventory(hisServices, servers)
  res.setHeader('Cache-Control', 'no-store')
  res.json(inventory)
}))

hisRouter.post('/services/:serviceId/status', requireAdmin, asyncHandler(async (req, res) => {
  const service = hisStatusServiceIdSchema.safeParse(req.params.serviceId)
  if (!service.success || (req.body !== undefined && (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length > 0))) {
    res.status(400).json({ error: 'Service ou paramètres de statut invalides.' })
    return
  }
  try {
    const job = await submitHisStatusJob(service.data)
    await recordAuditEvent(req, {
      action: 'his.status.request',
      targetType: 'service',
      targetId: service.data,
      targetLabel: service.data,
      details: { operation: 'status' },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(202).json({ job })
  } catch (error) {
    const status = error instanceof HisAgentClientError
      ? error.code === 'not_configured' ? 503 : error.code === 'rejected' ? 400 : 502
      : 502
    res.status(status).json({
      error: error instanceof HisAgentClientError ? error.message : 'Impossible de contacter l’agent HIS.',
    })
  }
}))

hisRouter.get('/status-history', asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) {
    res.status(401).json({ error: 'Authentification requise.' })
    return
  }
  const query = z.object({
    serviceId: hisStatusServiceIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }).strict().safeParse(req.query)
  if (!query.success) {
    res.status(400).json({ error: 'Filtres d’historique HIS invalides.' })
    return
  }
  const observations = await listHisStatusObservations(ownerId, query.data.serviceId, query.data.limit)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ observations })
}))

hisRouter.get('/jobs/:jobId', requireAdmin, asyncHandler(async (req, res) => {
  const query = z.object({ serviceId: hisStatusServiceIdSchema }).strict().safeParse(req.query)
  if (!z.string().uuid().safeParse(req.params.jobId).success || !query.success) {
    res.status(400).json({ error: 'Identifiant de tâche ou service HIS invalide.' })
    return
  }
  try {
    const job = await getHisStatusJob(req.params.jobId, query.data.serviceId)
    if (job.status === 'succeeded' && job.result && req.session.userId) {
      try {
        const observation = await recordHisStatusObservation(req.session.userId, job)
        if (observation) feedHisAttention(req.session.userId, buildStatusObservationSignals(observation as unknown as Parameters<typeof buildStatusObservationSignals>[0]))
      } catch {
        console.error('Unable to persist HIS status observation.')
      }
    }
    res.setHeader('Cache-Control', 'no-store')
    res.json({ job })
  } catch (error) {
    const status = error instanceof HisAgentClientError
      ? error.code === 'not_configured' ? 503 : error.code === 'rejected' ? 404 : 502
      : 502
    res.status(status).json({
      error: error instanceof HisAgentClientError ? error.message : 'Impossible de récupérer la tâche HIS.',
    })
  }
}))


hisRouter.get('/backup-policies', asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const policies = await listHisBackupPolicies(ownerId)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ policies })
}))

hisRouter.put('/backup-policies/:serviceId', requireAdmin, asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({
    enabled: z.boolean(),
    maxAgeDays: z.number().int().min(1).max(365),
    minimumArchives: z.number().int().min(1).max(100),
  }).strict().safeParse(req.body)
  const policy = parsed.success
    ? hisBackupPolicyInputSchema.safeParse({ serviceId: req.params.serviceId, ...parsed.data })
    : parsed
  if (!policy.success) { res.status(400).json({ error: 'Politique de sauvegarde HIS invalide.' }); return }
  const saved = await saveHisBackupPolicy({ ownerId, actorId: ownerId, policy: policy.data })
  await recordAuditEvent(req, {
    action: 'his.backup.policy',
    targetType: 'service',
    targetId: policy.data.serviceId,
    targetLabel: policy.data.serviceId,
    details: { enabled: policy.data.enabled, maxAgeDays: policy.data.maxAgeDays, minimumArchives: policy.data.minimumArchives },
  })
  res.setHeader('Cache-Control', 'no-store')
  res.json({ policy: saved })
}))

hisRouter.get('/operator-change-reviews', asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) {
    res.status(401).json({ error: 'Authentification requise.' })
    return
  }
  const reviews = await listHisOperatorChangeReviews(ownerId)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ reviews })
}))

hisRouter.post('/operator-change-reviews', requireAdmin, asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) {
    res.status(401).json({ error: 'Authentification requise.' })
    return
  }
  const parsed = hisOperatorChangeReviewInputSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Décision de prévisualisation opérateur invalide.' })
    return
  }
  const review = await saveHisOperatorChangeReview({ ownerId, actorId: ownerId, review: parsed.data })
  await recordAuditEvent(req, {
    action: 'his.operator.change.review',
    targetType: 'service',
    targetId: parsed.data.serviceId,
    targetLabel: parsed.data.previewId.slice(0, 254),
    details: { kind: parsed.data.kind, decision: parsed.data.decision },
  })
  res.setHeader('Cache-Control', 'no-store')
  res.status(200).json({ review })
}))

hisRouter.get('/operator-change-plan-drafts', asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const drafts = await listHisOperatorChangePlanDrafts(ownerId)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ drafts })
}))

hisRouter.post('/operator-change-plan-drafts', requireAdmin, asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({
    previewId: z.string().min(1).max(320).regex(/^[A-Za-z0-9:._*|\\/-]+$/),
    idempotencyKey: z.string().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/),
    proposal: z.unknown(),
  }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Brouillon de plan de correction invalide.' }); return }
  try {
    const draft = await createHisOperatorChangePlanDraft({
      ownerId, actorId: ownerId, previewId: parsed.data.previewId,
      request: { idempotencyKey: parsed.data.idempotencyKey, proposal: parsed.data.proposal },
    })
    await recordAuditEvent(req, {
      action: 'his.operator.change.plan.draft',
      targetType: 'service',
      targetId: draft.serviceId,
      targetLabel: draft.previewId.slice(0, 254),
      details: { kind: draft.kind, planDigest: draft.planDigest },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ draft })
  } catch (error) {
    if (error instanceof HisOperatorChangePlanDraftError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'not_accepted' ? 409 : error.code === 'conflict' ? 409 : 400
      res.status(status).json({ error: error.message })
      return
    }
    throw error
  }
}))

hisRouter.post('/operator-change-plan-drafts/:draftId/decision', requireAdmin, asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({
    planDigest: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(['approve-for-manual-review', 'reject']),
    acknowledgeImpacts: z.literal(true),
  }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Décision de plan de correction invalide.' }); return }
  try {
    const draft = await decideHisOperatorChangePlanDraft({
      ownerId, actorId: ownerId, draftId: req.params.draftId, decision: parsed.data,
    })
    await recordAuditEvent(req, {
      action: 'his.operator.change.plan.decision',
      targetType: 'service',
      targetId: draft.serviceId,
      targetLabel: draft.previewId.slice(0, 254),
      details: { decision: parsed.data.decision, planDigest: draft.planDigest },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ draft, executionAvailable: false })
  } catch (error) {
    if (error instanceof HisOperatorChangePlanDraftError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'expired' ? 410 : error.code === 'conflict' ? 409 : 400
      res.status(status).json({ error: error.message })
      return
    }
    throw error
  }
}))

hisRouter.get('/operator-reviews', asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) {
    res.status(401).json({ error: 'Authentification requise.' })
    return
  }
  const reviews = await listHisOperatorReviews(ownerId)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ reviews })
}))

hisRouter.post('/operator-reviews', requireAdmin, asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) {
    res.status(401).json({ error: 'Authentification requise.' })
    return
  }
  const parsed = hisOperatorReviewInputSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Constat opérateur invalide.' })
    return
  }
  const review = await acknowledgeHisOperatorFinding({ ownerId, actorId: ownerId, finding: parsed.data })
  await recordAuditEvent(req, {
    action: 'his.operator.review',
    targetType: 'service',
    targetId: parsed.data.serviceId,
    targetLabel: parsed.data.findingId.slice(0, 254),
    details: { severity: parsed.data.severity },
  })
  res.setHeader('Cache-Control', 'no-store')
  res.status(200).json({ review })
}))

// Version source policies are owner-scoped. Only server-owned allowlisted identities can be synchronized.
const versionSourcePolicySchema = z.object({
  serviceId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  sourceKind: z.enum(['his-manifest', 'github-release', 'oci-registry', 'apt-package', 'service-probe']),
  sourceId: z.string().min(1).max(200),
  enabled: z.boolean().optional(),
  maxAgeSeconds: z.number().int().min(300).max(2592000).optional(),
}).strict()

// Adapter public keys are enrolled pending, then activated/revoked with explicit fingerprint confirmation.
hisRouter.get('/adapter-trust-keys', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const keys = await listHisAdapterTrustKeys(req.session.userId)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ keys })
}))

hisRouter.post('/adapter-trust-keys', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({
    keyId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
    target: z.object({
      serverId: z.string().regex(/^[a-f0-9]{24}$/),
      guestType: z.enum(['qemu', 'lxc']),
      guestId: z.number().int().min(100).max(999999999),
      instanceId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
    }).strict(),
    publicKeyPem: z.string().min(80).max(4096),
    expiresAt: z.string().datetime({ offset: true }).optional(),
  }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Métadonnées de clé adaptateur invalides.' }); return }
  try {
    const key = await registerHisAdapterTrustKey({
      ownerId: req.session.userId, actorId: req.session.userId, ...parsed.data,
      expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : undefined,
    }) as unknown as {
      keyId: string; fingerprint: string; status: string; instanceId: string
      target: { serverId: string; guestType: 'qemu' | 'lxc'; guestId: number; instanceId: string }
      expiresAt: Date | null
    }
    await recordAuditEvent(req, { action: 'his.adapter.key.register', targetType: 'service', targetId: parsed.data.keyId, targetLabel: parsed.data.keyId, details: { fingerprint: key.fingerprint, status: key.status, instanceId: key.instanceId } })
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ key: { keyId: key.keyId, fingerprint: key.fingerprint, status: key.status, target: key.target, expiresAt: key.expiresAt } })
  } catch (error) {
    if (error instanceof HisAdapterTrustKeyError) { res.status(error.code === 'invalid' ? 400 : error.code === 'conflict' ? 409 : 422).json({ error: error.message }); return }
    throw error
  }
}))

hisRouter.post('/adapter-trust-keys/:keyId/activate', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/), confirmation: z.string().min(1).max(80) }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Confirmation d’activation invalide.' }); return }
  try {
    const key = await activateHisAdapterTrustKey({ ownerId: req.session.userId, actorId: req.session.userId, keyId: req.params.keyId, expectedFingerprint: parsed.data.fingerprint, confirmation: parsed.data.confirmation }) as unknown as { fingerprint: string; status: string }
    await recordAuditEvent(req, { action: 'his.adapter.key.activate', targetType: 'service', targetId: req.params.keyId, targetLabel: req.params.keyId, details: { fingerprint: key.fingerprint, status: key.status } })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ key })
  } catch (error) {
    if (error instanceof HisAdapterTrustKeyError) { res.status(error.code === 'invalid' ? 400 : error.code === 'conflict' ? 409 : 422).json({ error: error.message }); return }
    if (error instanceof HisAgentPreprodError) { res.status(error.code === 'invalid' ? 400 : 422).json({ error: error.message }); return }
    throw error
  }
}))

hisRouter.post('/adapter-trust-keys/instance/:instanceId/emergency-stop', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({ confirmation: z.string().min(1).max(160) }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Confirmation d’arrêt d’urgence invalide.' }); return }
  try {
    const result = await emergencyRevokeHisAdapterInstance({ ownerId: req.session.userId, actorId: req.session.userId, instanceId: req.params.instanceId, confirmation: parsed.data.confirmation })
    await recordAuditEvent(req, { action: 'his.adapter.key.emergency_stop', targetType: 'service', targetId: req.params.instanceId, targetLabel: req.params.instanceId, details: { revokedCount: result.revokedCount, stoppedAt: result.stoppedAt.toISOString() } })
    res.setHeader('Cache-Control', 'no-store')
    res.json(result)
  } catch (error) {
    if (error instanceof HisAdapterTrustKeyError) { res.status(error.code === 'invalid' ? 400 : error.code === 'conflict' ? 409 : 422).json({ error: error.message }); return }
    throw error
  }
}))
hisRouter.post('/adapter-trust-keys/:keyId/revoke', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/), confirmation: z.string().min(1).max(80) }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Confirmation de révocation invalide.' }); return }
  try {
    const key = await revokeHisAdapterTrustKey({ ownerId: req.session.userId, actorId: req.session.userId, keyId: req.params.keyId, expectedFingerprint: parsed.data.fingerprint, confirmation: parsed.data.confirmation }) as unknown as { fingerprint: string; status: string }
    await recordAuditEvent(req, { action: 'his.adapter.key.revoke', targetType: 'service', targetId: req.params.keyId, targetLabel: req.params.keyId, details: { fingerprint: key.fingerprint, status: key.status } })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ key })
  } catch (error) {
    if (error instanceof HisAdapterTrustKeyError) { res.status(error.code === 'invalid' ? 400 : error.code === 'conflict' ? 409 : 422).json({ error: error.message }); return }
    throw error
  }
}))
hisRouter.get('/preprod-attestations', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const attestations = await listHisAgentPreprodAttestations(req.session.userId)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ attestations })
}))

hisRouter.post('/preprod-attestations', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({
    instanceId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
    runId: z.string().uuid(),
    target: z.object({ serverId: z.string().regex(/^[a-f0-9]{24}$/), guestType: z.enum(['qemu', 'lxc']), guestId: z.number().int().min(100).max(999999999), instanceId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/) }).strict(),
    agentVersion: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/),
    protocolVersion: z.literal(1),
    proxmoxVersion: z.string().regex(/^[0-9]+\.[0-9]+(?:\.[0-9]+)?$/),
    checks: z.array(z.object({ id: z.enum(HIS_AGENT_PREPROD_REQUIRED_CHECKS), status: z.enum(['passed', 'failed']), evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).length(HIS_AGENT_PREPROD_REQUIRED_CHECKS.length),
    keyFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    bundleDigest: z.string().regex(/^[a-f0-9]{64}$/),
    runnerKeyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
    runnerSignature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Dossier de préproduction invalide ou incomplet.' }); return }
  try {
    const attestation = await submitHisAgentPreprodAttestation({ ownerId: req.session.userId, actorId: req.session.userId, ...parsed.data })
    await recordAuditEvent(req, { action: 'his.adapter.preprod.submit', targetType: 'service', targetId: parsed.data.instanceId, targetLabel: parsed.data.instanceId, details: { runId: parsed.data.runId, attestationDigest: attestation.attestationDigest, status: attestation.status } })
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ attestation: { runId: attestation.runId, attestationDigest: attestation.attestationDigest, status: attestation.status, checks: attestation.checks } })
  } catch (error) {
    if (error instanceof HisAgentPreprodError) { res.status(error.code === 'invalid' ? 400 : error.code === 'conflict' ? 409 : 422).json({ error: error.message }); return }
    throw error
  }
}))

hisRouter.post('/preprod-attestations/:runId/approve', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({ instanceId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/), attestationDigest: z.string().regex(/^[a-f0-9]{64}$/), confirmation: z.string().min(1).max(80) }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Confirmation de préproduction invalide.' }); return }
  try {
    const attestation = await approveHisAgentPreprodAttestation({ ownerId: req.session.userId, actorId: req.session.userId, runId: req.params.runId, ...parsed.data })
    await recordAuditEvent(req, { action: 'his.adapter.preprod.approve', targetType: 'service', targetId: parsed.data.instanceId, targetLabel: parsed.data.instanceId, details: { runId: req.params.runId, attestationDigest: parsed.data.attestationDigest, expiresAt: attestation.expiresAt } })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ attestation })
  } catch (error) {
    if (error instanceof HisAgentPreprodError) { res.status(error.code === 'invalid' ? 400 : error.code === 'not_found' ? 404 : error.code === 'blocked' ? 422 : 409).json({ error: error.message }); return }
    throw error
  }
}))

hisRouter.post('/preprod-attestations/:runId/reject', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({ instanceId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/), attestationDigest: z.string().regex(/^[a-f0-9]{64}$/), confirmation: z.string().min(1).max(80) }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Confirmation de rejet invalide.' }); return }
  try {
    const attestation = await rejectHisAgentPreprodAttestation({ ownerId: req.session.userId, actorId: req.session.userId, runId: req.params.runId, ...parsed.data })
    await recordAuditEvent(req, { action: 'his.adapter.preprod.reject', targetType: 'service', targetId: parsed.data.instanceId, targetLabel: parsed.data.instanceId, details: { runId: req.params.runId, attestationDigest: parsed.data.attestationDigest, status: attestation.status } })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ attestation })
  } catch (error) {
    if (error instanceof HisAgentPreprodError) { res.status(error.code === 'invalid' ? 400 : error.code === 'not_found' ? 404 : error.code === 'blocked' ? 422 : 409).json({ error: error.message }); return }
    throw error
  }
}))
hisRouter.post('/preprod-attestations/:runId/revoke', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({ instanceId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/), attestationDigest: z.string().regex(/^[a-f0-9]{64}$/), confirmation: z.string().min(1).max(80) }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Confirmation de révocation invalide.' }); return }
  try {
    const attestation = await revokeHisAgentPreprodAttestation({ ownerId: req.session.userId, actorId: req.session.userId, runId: req.params.runId, ...parsed.data })
    await recordAuditEvent(req, { action: 'his.adapter.preprod.revoke', targetType: 'service', targetId: parsed.data.instanceId, targetLabel: parsed.data.instanceId, details: { runId: req.params.runId, attestationDigest: parsed.data.attestationDigest, status: attestation.status } })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ attestation })
  } catch (error) {
    if (error instanceof HisAgentPreprodError) { res.status(error.code === 'invalid' ? 400 : error.code === 'not_found' ? 404 : error.code === 'blocked' ? 422 : 409).json({ error: error.message }); return }
    throw error
  }
}))
hisRouter.get('/version-sources', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const [policies, observations] = await Promise.all([
    listHisVersionSourcePolicies(req.session.userId),
    listHisVersionObservations(req.session.userId),
  ])
  res.setHeader('Cache-Control', 'no-store')
  res.json({ policies, observations, synchronizationAvailable: true })
}))

hisRouter.post('/version-sources', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = versionSourcePolicySchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Politique de source de version invalide.' }); return }
  try {
    const policy = await saveHisVersionSourcePolicy({ ...parsed.data, ownerId: req.session.userId, actorId: req.session.userId }, env.HIS_VERSION_SOURCE_ALLOWLIST_JSON)
    await recordAuditEvent(req, { action: 'his.version.source.policy', targetType: 'service', targetId: parsed.data.serviceId, targetLabel: parsed.data.serviceId, details: { sourceKind: parsed.data.sourceKind, sourceId: parsed.data.sourceId, enabled: parsed.data.enabled ?? false, maxAgeSeconds: parsed.data.maxAgeSeconds ?? 86400 } })
    res.setHeader('Cache-Control', 'no-store')
    res.status(200).json({ policy })
  } catch (error) {
    if (error instanceof HisVersionSourceSyncError) { res.status(error.code === 'invalid' ? 400 : 409).json({ error: error.message }); return }
    throw error
  }
}))

hisRouter.post('/version-sources/:serviceId/sync', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = z.object({
    sourceKind: z.enum(['his-manifest', 'github-release', 'oci-registry', 'apt-package', 'service-probe']),
    sourceId: z.string().min(1).max(200),
  }).strict().safeParse(req.body)
  if (!parsed.success || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(req.params.serviceId)) { res.status(400).json({ error: 'Demande de synchronisation invalide.' }); return }
  try {
    const result = await syncHisVersionSource({ ownerId: req.session.userId, serviceId: req.params.serviceId, ...parsed.data, allowlist: env.HIS_VERSION_SOURCE_ALLOWLIST_JSON })
    await recordAuditEvent(req, { action: 'his.version.source.sync', targetType: 'service', targetId: req.params.serviceId, targetLabel: req.params.serviceId, details: { sourceKind: parsed.data.sourceKind, sourceId: parsed.data.sourceId, status: result.record?.status ?? result.freshness } })
    res.setHeader('Cache-Control', 'no-store')
    res.status(result.freshness === 'source_error' ? 502 : 200).json({ ...result, synchronizationAvailable: true })
  } catch (error) {
    if (error instanceof HisVersionSourceSyncError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'disabled' ? 409 : error.code === 'not_supported' ? 422 : 400
      res.status(status).json({ error: error.message }); return
    }
    throw error
  }
}))