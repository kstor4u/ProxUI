import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { renderApplicationDeploymentPlanExport } from '../services/application-deployment-plan-export.js'
import { env } from '../config/env.js'
import { createLiveApplicationDeploymentPreview, LiveDeploymentPreviewError } from '../services/application-deployment-live-preview.js'
import { approveApplicationDeploymentPlan, revokeApplicationDeploymentPlanApproval, ApplicationDeploymentApprovalError } from '../services/application-deployment-approvals.js'
import { listApplicationDeploymentPlanEvents } from '../services/application-deployment-plan-events.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { runApplicationDeploymentBatch } from '../services/application-deployment-batch-runner.js'
import { findApplicationDeploymentBatchConflicts } from '../services/application-deployment-batch.js'
import {
  getApplicationDeploymentPlan,
  listApplicationDeploymentPlans,
} from '../services/application-deployment-plans.js'

export const applicationDeploymentsRouter = Router()
applicationDeploymentsRouter.use(requireAuth)

const createPreviewSchema = z.object({
  idempotencyKey: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  templateId: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,95}$/),
  appVersion: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/).refine((value) => value.split('.').every((part) => Number.isSafeInteger(Number(part)))),
  serverId: z.string().regex(/^[a-f0-9]{24}$/),
  node: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  guestId: z.number().int().min(100).max(999999999),
  parameters: z.record(z.string(), z.unknown()).optional(),
  resourceProfile: z.enum(['minimal', 'recommended', 'custom']).default('minimal'),
  customResources: z.object({ vcpu: z.number().int().min(1).max(256).refine(Number.isSafeInteger), memoryMiB: z.number().int().min(128).max(1048576).refine(Number.isSafeInteger), diskGiB: z.number().int().min(1).max(1048576).refine(Number.isSafeInteger) }).strict().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.resourceProfile === 'custom' && value.customResources === undefined) ctx.addIssue({ code: 'custom', path: ['customResources'], message: 'Custom resources are required.' })
  if (value.resourceProfile !== 'custom' && value.customResources !== undefined) ctx.addIssue({ code: 'custom', path: ['customResources'], message: 'Custom resources require the custom profile.' })
}).refine((value) => value.parameters === undefined
  || (Object.keys(value.parameters).length <= 100 && JSON.stringify(value.parameters).length <= 16384), 'Parameter payload exceeds its bounds')

applicationDeploymentsRouter.post('/preview', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = createPreviewSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Paramètres de prévisualisation invalides.' }); return }
  try {
    const result = await createLiveApplicationDeploymentPreview({
      ...parsed.data,
      ownerId: req.session.userId,
      actorId: req.session.userId,
      allowedCidrs: env.PROXMOX_ALLOWED_CIDRS,
    })
    if (result.plan) await recordAuditEvent(req, {
      action: 'catalog.deployment.plan.create', targetType: 'service', targetId: String(result.plan._id),
      targetLabel: 'Prévisualisation de déploiement',
      details: { planDigest: result.plan.planDigest, status: result.plan.status, reused: result.reused },
    })
    const safePlan = result.plan
      ? await getApplicationDeploymentPlan(req.session.userId, String(result.plan._id))
      : null
    res.setHeader('Cache-Control', 'no-store')
    res.status(result.reused ? 200 : 201).json({ plan: safePlan, preview: result.preview, reused: result.reused })
  } catch (error) {
    if (error instanceof LiveDeploymentPreviewError) {
      res.status(error.code === 'invalid' ? 400 : error.code === 'not_found' ? 404 : 502).json({ error: error.message })
      return
    }
    throw error
  }
}))

const approveSchema = z.object({
  expectedPlanDigest: z.string().regex(/^[a-f0-9]{64}$/),
  confirmation: z.string().min(1).max(80),
  parameters: z.record(z.string(), z.unknown()).optional(),
}).strict().refine((value) => value.parameters === undefined
  || (Object.keys(value.parameters).length <= 100 && JSON.stringify(value.parameters).length <= 16384), 'Parameter payload exceeds its bounds')

const batchPreviewSchema = z.object({
  items: z.array(createPreviewSchema).min(1).max(10),
  stopOnError: z.boolean().default(false),
}).strict()

applicationDeploymentsRouter.post('/batch-preview', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = batchPreviewSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Lot de prévisualisations invalide.' }); return }
  const conflicts = findApplicationDeploymentBatchConflicts(parsed.data.items)
  if (conflicts.length) {
    res.status(409).json({ error: 'Le lot contient des cibles ou clés d’idempotence en double.', conflicts })
    return
  }
  const results = await runApplicationDeploymentBatch(
    parsed.data.items,
    2,
    parsed.data.stopOnError,
    async (item, index) => {
      try {
        const result = await createLiveApplicationDeploymentPreview({
          ...item, ownerId: req.session.userId!, actorId: req.session.userId!,
          allowedCidrs: env.PROXMOX_ALLOWED_CIDRS,
        })
        return {
          index, guestId: item.guestId, node: item.node,
          status: result.reused ? 'reused' as const : 'created' as const, planId: String(result.plan?._id),
          planStatus: result.plan?.status, planDigest: result.plan?.planDigest,
          reused: result.reused, blockers: result.preview.blockers, unknowns: result.preview.unknowns,
        }
      } catch (error) {
        return {
          index, status: 'failed' as const,
          error: error instanceof LiveDeploymentPreviewError ? error.message : 'Prévisualisation indisponible.',
        }
      }
    },
    (result) => result.status === 'failed',
    (item, index) => ({
      index, guestId: item.guestId, node: item.node,
      status: 'skipped' as const, error: 'Non lancé après un échec précédent.',
    }),
  )
  const created = results.filter((item) => item.status === 'created').length
  const reused = results.filter((item) => item.status === 'reused').length
  const failed = results.filter((item) => item.status === 'failed').length
  const skipped = results.filter((item) => item.status === 'skipped').length
  await recordAuditEvent(req, {
    action: 'catalog.deployment.plan.batch', targetType: 'service', targetLabel: 'Prévisualisations groupées',
    details: { total: results.length, created, reused, failed, skipped, stopOnError: parsed.data.stopOnError },
  })
  res.setHeader('Cache-Control', 'no-store')
  res.json({ results, total: results.length, created, reused, failed, skipped })
}))

applicationDeploymentsRouter.post('/:planId/approve', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const planId = z.string().regex(/^[a-f0-9]{24}$/).safeParse(req.params.planId)
  const parsed = approveSchema.safeParse(req.body)
  if (!planId.success || !parsed.success) { res.status(400).json({ error: 'Confirmation d’approbation invalide.' }); return }
  try {
    const plan = await approveApplicationDeploymentPlan({
      ownerId: req.session.userId,
      actorId: req.session.userId,
      planId: planId.data,
      expectedPlanDigest: parsed.data.expectedPlanDigest,
      confirmation: parsed.data.confirmation,
      parameters: parsed.data.parameters ?? {},
      allowedCidrs: env.PROXMOX_ALLOWED_CIDRS,
    })
    await recordAuditEvent(req, {
      action: 'catalog.deployment.plan.approve',
      targetType: 'service',
      targetId: String(plan._id),
      targetLabel: 'Approbation de prévisualisation',
      details: { planDigest: plan.planDigest, status: plan.status },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ plan, executionAvailable: false })
  } catch (error) {
    if (error instanceof ApplicationDeploymentApprovalError) {
      res.status(error.code === 'invalid' ? 400 : error.code === 'not_found' ? 404 : error.code === 'conflict' ? 409 : error.code === 'stale' ? 412 : 502)
        .json({ error: error.message })
      return
    }
    throw error
  }
}))

const revokeApprovalSchema = z.object({
  expectedPlanDigest: z.string().regex(/^[a-f0-9]{64}$/),
  confirmation: z.string().min(1).max(80),
}).strict()

applicationDeploymentsRouter.post('/:planId/revoke-approval', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const planId = z.string().regex(/^[a-f0-9]{24}$/).safeParse(req.params.planId)
  const parsed = revokeApprovalSchema.safeParse(req.body)
  if (!planId.success || !parsed.success) { res.status(400).json({ error: 'Confirmation de révocation invalide.' }); return }
  try {
    const plan = await revokeApplicationDeploymentPlanApproval({
      ownerId: req.session.userId, actorId: req.session.userId, planId: planId.data,
      expectedPlanDigest: parsed.data.expectedPlanDigest, confirmation: parsed.data.confirmation,
    })
    await recordAuditEvent(req, {
      action: 'catalog.deployment.plan.revoke', targetType: 'service',
      targetId: String(plan._id), targetLabel: 'Révocation d’approbation de prévisualisation',
      details: { planDigest: plan.planDigest, status: plan.status },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ plan, executionAvailable: false })
  } catch (error) {
    if (error instanceof ApplicationDeploymentApprovalError) {
      res.status(error.code === 'invalid' ? 400 : error.code === 'not_found' ? 404 : error.code === 'conflict' ? 409 : error.code === 'stale' ? 412 : 502)
        .json({ error: error.message })
      return
    }
    throw error
  }
}))

const listSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict()

applicationDeploymentsRouter.get('/', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = listSchema.safeParse(req.query)
  if (!parsed.success) { res.status(400).json({ error: 'Limite de pagination invalide.' }); return }
  const plans = await listApplicationDeploymentPlans(req.session.userId, parsed.data.limit)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ plans })
}))

applicationDeploymentsRouter.get('/:planId', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const planId = z.string().regex(/^[a-f0-9]{24}$/).safeParse(req.params.planId)
  if (!planId.success) { res.status(400).json({ error: 'Identifiant de plan invalide.' }); return }
  const plan = await getApplicationDeploymentPlan(req.session.userId, planId.data)
  if (!plan) { res.status(404).json({ error: 'Plan introuvable.' }); return }
  res.setHeader('Cache-Control', 'no-store')
  res.json({ plan })
}))

applicationDeploymentsRouter.get('/:planId/events', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const planId = z.string().regex(/^[a-f0-9]{24}$/).safeParse(req.params.planId)
  const parsed = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).strict().safeParse(req.query)
  if (!planId.success || !parsed.success) { res.status(400).json({ error: 'Paramètres de timeline invalides.' }); return }
  const plan = await getApplicationDeploymentPlan(req.session.userId, planId.data)
  if (!plan) { res.status(404).json({ error: 'Plan introuvable.' }); return }
  const events = await listApplicationDeploymentPlanEvents(req.session.userId, planId.data, parsed.data.limit)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ events })
}))

const exportSchema = z.object({ format: z.enum(['json', 'markdown']).default('json') }).strict()

applicationDeploymentsRouter.get('/:planId/export', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const planId = z.string().regex(/^[a-f0-9]{24}$/).safeParse(req.params.planId)
  if (!planId.success) { res.status(400).json({ error: 'Identifiant de plan invalide.' }); return }
  const parsed = exportSchema.safeParse(req.query)
  if (!parsed.success) { res.status(400).json({ error: 'Format d’export invalide.' }); return }
  const plan = await getApplicationDeploymentPlan(req.session.userId, planId.data)
  if (!plan) { res.status(404).json({ error: 'Plan introuvable.' }); return }
  const content = renderApplicationDeploymentPlanExport({
    _id: String(plan._id), planDigest: plan.planDigest, status: plan.status,
    staleReasons: plan.staleReasons, createdAt: plan.createdAt, expiresAt: plan.expiresAt,
    approvedAt: plan.approvedAt, approvedDigest: plan.approvedDigest,
    revokedAt: plan.revokedAt, revokedDigest: plan.revokedDigest, preview: plan.preview,
  }, parsed.data.format)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Disposition', `attachment; filename="proxui-plan-${planId.data}.${parsed.data.format === 'json' ? 'json' : 'md'}"`)
  res.type(parsed.data.format === 'json' ? 'application/json' : 'text/markdown').send(content)
}))
