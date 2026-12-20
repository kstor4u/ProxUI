import { Router } from 'express'
import { requireAuth } from '../middleware/require-auth.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { hisServices } from '../services/his/catalog.js'

export const hisRouter = Router()
hisRouter.use(requireAuth)

// The catalogue is descriptive only until a dedicated, authenticated HIS agent
// is installed. No shell command or job can be submitted through this endpoint.
hisRouter.get('/services', asyncHandler(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json({
    executionReady: false,
    executionMessage: 'Agent HIS non configuré : les opérations restent désactivées.',
    services: hisServices,
  })
}))
