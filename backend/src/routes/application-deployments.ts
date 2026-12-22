import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { renderApplicationDeploymentPlanExport } from '../services/application-deployment-plan-export.js'
import {
  getApplicationDeploymentPlan,
  listApplicationDeploymentPlans,
} from '../services/application-deployment-plans.js'
import { listApplicationDeploymentPlanEvents } from '../services/application-deployment-plan-events.js'

export const applicationDeploymentsRouter = Router()
applicationDeploymentsRouter.use(requireAuth)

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
  if (!planId.success) { res.status(400).json({ error: 'Identifiant de plan invalide.' }); return }
  const parsed = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).strict().safeParse(req.query)
  if (!parsed.success) { res.status(400).json({ error: 'Limite de timeline invalide.' }); return }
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
  const content = renderApplicationDeploymentPlanExport({ ...plan, _id: String(plan._id) }, parsed.data.format)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Disposition', `attachment; filename="proxui-plan-${planId.data}.${parsed.data.format === 'json' ? 'json' : 'md'}"`)
  res.type(parsed.data.format === 'json' ? 'application/json' : 'text/markdown').send(content)
}))
