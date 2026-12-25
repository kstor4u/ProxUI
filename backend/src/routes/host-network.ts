import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { env } from '../config/env.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { getHostNetworkStatus } from '../services/host-network/status.js'

export const hostNetworkRouter = Router()

export const hostNetworkStatusLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de demandes de diagnostic réseau. Réessaie dans une minute.' },
})

hostNetworkRouter.get('/status', requireAdmin, hostNetworkStatusLimiter, asyncHandler(async (_req, res) => {
  res.json(await getHostNetworkStatus(env.HOST_NETWORK_SOCKET_PATH))
}))
