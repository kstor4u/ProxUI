import { Router } from 'express'
import { requireAuth } from '../middleware/require-auth.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { getHisCatalogComparison } from '../services/his/catalog-comparison.js'

export const hisCatalogComparisonRouter = Router()
hisCatalogComparisonRouter.use(requireAuth)

hisCatalogComparisonRouter.get('/compare', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const comparison = await getHisCatalogComparison(req.session.userId)
  res.setHeader('Cache-Control', 'no-store')
  res.json(comparison)
}))
