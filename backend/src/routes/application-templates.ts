import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { createApplicationDeploymentTemplate, listApplicationDeploymentTemplates } from '../services/application-template-repository.js'

export const applicationTemplateRouter = Router()
applicationTemplateRouter.use(requireAuth)

const listSchema = z.object({
  q: z.string().trim().min(1).max(80).optional(),
  appId: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,95}$/).optional(),
  trustState: z.enum(['unverified', 'trusted', 'rejected']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
}).strict()

applicationTemplateRouter.get('/', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = listSchema.safeParse(req.query)
  if (!parsed.success) { res.status(400).json({ error: 'Filtres de templates invalides.' }); return }
  const result = await listApplicationDeploymentTemplates(req.session.userId, parsed.data)
  res.setHeader('Cache-Control', 'no-store')
  res.json(result)
}))

applicationTemplateRouter.post('/', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  try {
    const created = await createApplicationDeploymentTemplate(req.session.userId, req.session.userId, req.body)
    const value = created.toObject()
    const { ownerId: _ownerId, createdBy: _createdBy, ...template } = value
    await recordAuditEvent(req, {
      action: 'catalog.template.create',
      targetType: 'service',
      targetId: template.templateId + '@' + template.appVersion,
      targetLabel: template.appId,
      details: { templateId: template.templateId, appId: template.appId, appVersion: template.appVersion, specDigest: template.specDigest, trustState: template.trustState },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ template })
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      res.status(409).json({ error: 'Ce template et cette version existent déjà.' })
      return
    }
    if (error instanceof Error && (error.message.includes('Invalid') || error.name === 'ZodError')) {
      res.status(400).json({ error: 'Définition de template invalide.' })
      return
    }
    throw error
  }
}))
