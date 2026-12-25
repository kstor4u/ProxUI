import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { env } from '../config/env.js'
import { ApplicationCatalogSignatureError, createApplicationCatalogEntry, listApplicationCatalogEntries, verifyAndStoreApplicationCatalogSignature } from '../services/application-catalog-repository.js'
import { addApplicationCatalogFavorite, listApplicationCatalogFavorites, removeApplicationCatalogFavorite } from '../services/application-catalog-favorites.js'

export const applicationCatalogRouter = Router()
applicationCatalogRouter.use(requireAuth)

const listSchema = z.object({
  q: z.string().trim().min(1).max(80).optional(),
  category: z.string().trim().min(1).max(48).optional(),
  trustState: z.enum(['unverified', 'trusted', 'rejected']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
}).strict()


const signatureSchema = z.object({
  keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  signedAt: z.string().datetime({ offset: true }),
}).strict()


applicationCatalogRouter.get('/favorites', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const favorites = await listApplicationCatalogFavorites(req.session.userId)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ favorites })
}))

applicationCatalogRouter.put('/:appId/:version/favorite', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  try {
    const favorite = await addApplicationCatalogFavorite(req.session.userId, req.params.appId, req.params.version)
    await recordAuditEvent(req, {
      action: 'catalog.application.favorite.add', targetType: 'service',
      targetId: favorite.appId + '@' + favorite.version, targetLabel: 'Favori catalogue ajouté',
      details: { appId: favorite.appId, version: favorite.version },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ favorite })
  } catch (error) {
    if (error instanceof Error && (error.message.includes('Invalid') || error.message.includes('not found'))) {
      res.status(error.message.includes('not found') ? 404 : 400).json({ error: 'Application favorite is invalid or unavailable.' })
      return
    }
    throw error
  }
}))

applicationCatalogRouter.delete('/:appId/:version/favorite', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  try {
    const removed = await removeApplicationCatalogFavorite(req.session.userId, req.params.appId, req.params.version)
    if (!removed) { res.status(404).json({ error: 'Favorite not found.' }); return }
    await recordAuditEvent(req, {
      action: 'catalog.application.favorite.remove', targetType: 'service',
      targetId: req.params.appId + '@' + req.params.version, targetLabel: 'Favori catalogue retiré',
      details: { appId: req.params.appId, version: req.params.version },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ removed: true })
  } catch (error) {
    if (error instanceof Error && error.message.includes('Invalid')) {
      res.status(400).json({ error: 'Application favorite is invalid.' })
      return
    }
    throw error
  }
}))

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

applicationCatalogRouter.post('/:appId/:version/signature', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = signatureSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Enveloppe de signature invalide.' }); return }
  try {
    const result = await verifyAndStoreApplicationCatalogSignature({
      ownerId: req.session.userId,
      appId: req.params.appId,
      version: req.params.version,
      signature: parsed.data,
      trustedKeys: env.PROXUI_CATALOG_TRUST_KEYS_JSON,
    })
    await recordAuditEvent(req, {
      action: 'catalog.application.signature.verify',
      targetType: 'service',
      targetId: req.params.appId + '@' + req.params.version,
      targetLabel: 'Vérification de signature catalogue',
      details: {
        appId: req.params.appId,
        version: req.params.version,
        trustState: result.verification.trustState,
        reason: result.verification.reason,
        keyId: result.verification.keyId ?? 'unknown',
      },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(result.verification.trustState === 'rejected' ? 422 : 200).json({
      entry: result.entry,
      verification: result.verification,
    })
  } catch (error) {
    if (error instanceof ApplicationCatalogSignatureError) {
      res.status(error.code === 'not_found' ? 404 : 409).json({ error: error.message })
      return
    }
    throw error
  }
}))
