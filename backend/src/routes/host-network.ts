import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { env } from '../config/env.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { getHostNetworkStatus, getHostVpnStatus, getHostWifiScan } from '../services/host-network/status.js'
import { getHostProtectedRoutes } from '../services/host-network/routes.js'
import { preflightHostWireGuardProfile } from '../services/host-network/wireguard-preflight.js'

export const hostNetworkRouter = Router()

export const hostNetworkStatusLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de demandes de diagnostic réseau. Réessaie dans une minute.' },
})


hostNetworkRouter.get('/routes', requireAdmin, hostNetworkStatusLimiter, asyncHandler(async (_req, res) => {
  try {
    res.json(await getHostProtectedRoutes(env.HOST_NETWORK_SOCKET_PATH))
  } catch {
    res.status(503).json({ error: 'Routes réseau hôte indisponibles ou incomplètes.' })
  }
}))

hostNetworkRouter.post('/wireguard/preflight', requireAdmin, hostNetworkStatusLimiter, asyncHandler(async (req, res) => {
  try {
    const result = await preflightHostWireGuardProfile(env.HOST_NETWORK_SOCKET_PATH, req.body)
    res.status(result.success ? 200 : 422).json(result)
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid-preflight-request') {
      res.status(400).json({ error: 'Profil WireGuard invalide ou champs non autorisés.' })
      return
    }
    res.status(503).json({ error: 'Prévalidation WireGuard hôte indisponible.' })
  }
}))

hostNetworkRouter.get('/status', requireAdmin, hostNetworkStatusLimiter, asyncHandler(async (_req, res) => {
  res.json(await getHostNetworkStatus(env.HOST_NETWORK_SOCKET_PATH))
}))

export const hostWifiScanLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de scans Wi-Fi. Réessaie dans une minute.' },
})

hostNetworkRouter.get('/wifi/scan', requireAdmin, hostWifiScanLimiter, asyncHandler(async (req, res) => {
  const interfaceName = req.query.interface
  if (typeof interfaceName !== 'string' || !/^[A-Za-z0-9_.:-]{1,15}$/.test(interfaceName)) {
    res.status(400).json({ error: 'Interface Wi-Fi invalide.' })
    return
  }
  try {
    res.json(await getHostWifiScan(env.HOST_NETWORK_SOCKET_PATH, interfaceName))
  } catch (error) {
    if (error instanceof Error && error.message === 'scan-rate-limited') {
      res.status(429).json({ error: 'Un scan récent est déjà disponible. Réessaie dans 30 secondes.' })
      return
    }
    res.status(503).json({ error: 'Scan Wi-Fi indisponible.' })
  }
}))

hostNetworkRouter.get('/vpn/status', requireAdmin, hostNetworkStatusLimiter, asyncHandler(async (_req, res) => {
  try {
    res.json(await getHostVpnStatus(env.HOST_NETWORK_SOCKET_PATH))
  } catch {
    res.status(503).json({ error: 'État VPN hôte indisponible.' })
  }
}))
