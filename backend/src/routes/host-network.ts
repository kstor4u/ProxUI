import { Router } from 'express'
import { env } from '../config/env.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { getHostNetworkStatus } from '../services/host-network/status.js'

export const hostNetworkRouter = Router()

hostNetworkRouter.get('/status', requireAdmin, asyncHandler(async (_req, res) => {
  res.json(await getHostNetworkStatus(env.HOST_NETWORK_SOCKET_PATH))
}))
