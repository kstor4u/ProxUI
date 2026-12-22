import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { createApplicationCatalogEntry, listApplicationCatalogEntries } from '../services/application-catalog-repository.js'

export const applicationCatalogRouter = Router()
applicationCatalogRouter.use(requireAuth)

const listSchema = z.object({
  q: z.string().trim().min(1).max(80).optional(),
  category: z.string().trim().min(1).max(48).optional(),
  trustState: z.enum(['unverified', 'trusted', 'rejected']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
}).strict()

applicationCatalogRouter.get('/', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = listSchema.safeParse(req.query)
  if (!parsed.success) { res.status(400).json({ error: 'Filtres du catalogue invalides.' }); return }
  const result = await listApplicationCatalogEntries(req.session.userId, parsed.data)
  res.setHeader('Cache-Control', 'no-store')
  res.json(result)
}))

applicationCatalogRouter.post('/', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  try {
    const created = await createApplicationCatalogEntry(req.session.userId, req.session.userId, req.body)
    const value = created.toObject()
    const { ownerId: _ownerId, createdBy: _createdBy, ...entry } = value
    await recordAuditEvent(req, {
      action: 'catalog.application.create',
      targetType: 'service',
      targetId: entry.appId + '@' + entry.version,
      targetLabel: entry.displayName,
      details: { appId: entry.appId, version: entry.version, definitionDigest: entry.definitionDigest, trustState: entry.trustState },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ entry })
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      res.status(409).json({ error: 'Cette application et cette version existent déjà dans le catalogue.' })
      return
    }
    if (error instanceof Error && (error.message.includes('Invalid') || error.name === 'ZodError')) {
      res.status(400).json({ error: 'Définition d’application invalide.' })
      return
    }
    throw error
  }
}))
