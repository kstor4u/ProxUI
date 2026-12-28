import { Router, type Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { asyncHandler } from '../middleware/async-handler.js'
import { noStore } from '../middleware/no-store.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { createWireGuardPeer, getWireGuardPeerConfig, getWireGuardPeerQr, listWireGuardPeers, revokeWireGuardPeer, WireGuardManagerError } from '../services/wireguard-manager.js'

export const wireGuardDevicesRouter = Router()
wireGuardDevicesRouter.use(noStore)
wireGuardDevicesRouter.use(requireAdmin)

export const wireGuardDevicesLimiter = rateLimit({
  windowMs: 60_000,
  limit: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de modifications WireGuard. Réessaie dans une minute.' },
})

const nameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
const createSchema = z.object({
  name: nameSchema,
  profile: z.enum(['lan', 'backup', 'internet', 'tor']),
}).strict()

function managerError(res: Response, error: unknown): void {
  if (error instanceof WireGuardManagerError && error.status === 404) {
    res.status(404).json({ error: 'Appareil WireGuard introuvable.' })
    return
  }
  if (error instanceof WireGuardManagerError && error.status === 409) {
    res.status(409).json({ error: 'Ce nom d’appareil WireGuard existe déjà.' })
    return
  }
  res.status(503).json({ error: 'Gestionnaire WireGuard indisponible ou opération refusée.' })
}

wireGuardDevicesRouter.get('/devices', wireGuardDevicesLimiter, asyncHandler(async (_req, res) => {
  try {
    res.json({ devices: await listWireGuardPeers() })
  } catch (error) {
    managerError(res, error)
  }
}))

wireGuardDevicesRouter.post('/devices', wireGuardDevicesLimiter, asyncHandler(async (req, res) => {
  const parsed = createSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Nom ou profil WireGuard invalide.' })
    return
  }
  try {
    const config = await createWireGuardPeer(parsed.data)
    await recordAuditEvent(req, {
      action: 'wireguard.device.create',
      targetType: 'service',
      targetId: parsed.data.name,
      targetLabel: parsed.data.name,
      details: { profile: parsed.data.profile },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ name: parsed.data.name, config })
  } catch (error) {
    managerError(res, error)
  }
}))

wireGuardDevicesRouter.get('/devices/:name/qr', wireGuardDevicesLimiter, asyncHandler(async (req, res) => {
  if (!nameSchema.safeParse(req.params.name).success) {
    res.status(400).json({ error: 'Nom d’appareil WireGuard invalide.' })
    return
  }
  try {
    const image = await getWireGuardPeerQr(req.params.name)
    await recordAuditEvent(req, {
      action: 'wireguard.device.config.export',
      targetType: 'service',
      targetId: req.params.name,
      targetLabel: req.params.name,
      details: { format: 'qr' },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.type('png').send(image)
  } catch (error) {
    managerError(res, error)
  }
}))

wireGuardDevicesRouter.get('/devices/:name/config', wireGuardDevicesLimiter, asyncHandler(async (req, res) => {
  if (!nameSchema.safeParse(req.params.name).success) {
    res.status(400).json({ error: 'Nom d’appareil WireGuard invalide.' })
    return
  }
  try {
    const config = await getWireGuardPeerConfig(req.params.name)
    await recordAuditEvent(req, {
      action: 'wireguard.device.config.export',
      targetType: 'service',
      targetId: req.params.name,
      targetLabel: req.params.name,
    })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ config })
  } catch (error) {
    managerError(res, error)
  }
}))

wireGuardDevicesRouter.delete('/devices/:name', wireGuardDevicesLimiter, asyncHandler(async (req, res) => {
  if (!nameSchema.safeParse(req.params.name).success) {
    res.status(400).json({ error: 'Nom d’appareil WireGuard invalide.' })
    return
  }
  try {
    await revokeWireGuardPeer(req.params.name)
    await recordAuditEvent(req, {
      action: 'wireguard.device.revoke',
      targetType: 'service',
      targetId: req.params.name,
      targetLabel: req.params.name,
    })
    res.status(204).end()
  } catch (error) {
    managerError(res, error)
  }
}))
