import { Router, type Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { asyncHandler } from '../middleware/async-handler.js'
import { noStore } from '../middleware/no-store.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { addSshDevice, listSshDevices, revokeSshDevice, SshManagerError } from '../services/ssh-manager.js'
import { isSshPublicKey } from '../services/ssh-public-key.js'

export const sshDevicesRouter = Router()
sshDevicesRouter.use(noStore)
sshDevicesRouter.use(requireAdmin)

export const sshDevicesLimiter = rateLimit({
  windowMs: 60_000,
  limit: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de modifications SSH. Réessaie dans une minute.' },
})

const idSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)


const addSchema = z.object({
  id: idSchema,
  label: z.string().min(1).max(64).refine(value => !/[\r\n\u0000-\u001f]/.test(value)),
  publicKey: z.string().min(32).max(4096).refine(isSshPublicKey),
}).strict()

function managerError(res: Response, error: unknown): void {
  if (error instanceof SshManagerError && error.status === 400) {
    res.status(400).json({ error: 'La clé publique SSH a été refusée. Vérifie son format et la taille de la clé RSA.' })
    return
  }
  if (error instanceof SshManagerError && error.status === 404) {
    res.status(404).json({ error: 'Appareil SSH introuvable.' })
    return
  }
  if (error instanceof SshManagerError && error.status === 409) {
    res.status(409).json({ error: 'Cet identifiant ou cette clé SSH est déjà enregistré.' })
    return
  }
  res.status(503).json({ error: 'Gestionnaire SSH indisponible ou opération refusée.' })
}

sshDevicesRouter.get('/devices', sshDevicesLimiter, asyncHandler(async (_req, res) => {
  try {
    res.json({ devices: await listSshDevices(), target: 'Proxmox host administrator' })
  } catch (error) {
    managerError(res, error)
  }
}))

sshDevicesRouter.post('/devices', sshDevicesLimiter, asyncHandler(async (req, res) => {
  const parsed = addSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Identifiant, libellé ou clé publique SSH invalide.' })
    return
  }
  try {
    const device = await addSshDevice(parsed.data)
    await recordAuditEvent(req, {
      action: 'ssh.device.create',
      targetType: 'service',
      targetId: device.id,
      targetLabel: device.label,
      details: { fingerprint: device.fingerprint },
    })
    res.status(201).json({ device })
  } catch (error) {
    managerError(res, error)
  }
}))

sshDevicesRouter.delete('/devices/:id', sshDevicesLimiter, asyncHandler(async (req, res) => {
  if (!idSchema.safeParse(req.params.id).success) {
    res.status(400).json({ error: 'Identifiant d’appareil SSH invalide.' })
    return
  }
  try {
    await revokeSshDevice(req.params.id)
    await recordAuditEvent(req, {
      action: 'ssh.device.revoke',
      targetType: 'service',
      targetId: req.params.id,
      targetLabel: req.params.id,
    })
    res.status(204).end()
  } catch (error) {
    managerError(res, error)
  }
}))
