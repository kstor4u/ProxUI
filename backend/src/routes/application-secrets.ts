import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { recordAuditEvent } from '../services/audit/record.js'
import {
  createApplicationSecret,
  listApplicationSecretMetadata,
  revokeApplicationSecret,
} from '../services/application-secrets.js'

export const applicationSecretsRouter = Router()
applicationSecretsRouter.use(requireAuth)

const createSchema = z.object({
  name: z.string().trim().min(1).max(96),
  value: z.string().min(1).max(16384),
}).strict()

applicationSecretsRouter.get('/', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const secrets = await listApplicationSecretMetadata(req.session.userId)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ secrets })
}))

applicationSecretsRouter.post('/', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = createSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Définition de secret invalide.' }); return }
  try {
    const secret = await createApplicationSecret(req.session.userId, parsed.data.name, parsed.data.value)
    await recordAuditEvent(req, {
      action: 'catalog.secret.create',
      targetType: 'service',
      targetId: secret.secretRef,
      targetLabel: secret.name,
      details: { secretRef: secret.secretRef },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(201).json({ secret })
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Invalid secret')) {
      res.status(400).json({ error: 'Définition de secret invalide.' })
      return
    }
    throw error
  }
}))

applicationSecretsRouter.delete('/:secretRef', requireAdmin, asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const secretRef = z.string().uuid().safeParse(req.params.secretRef)
  if (!secretRef.success) { res.status(400).json({ error: 'Référence de secret invalide.' }); return }
  const revoked = await revokeApplicationSecret(req.session.userId, secretRef.data)
  if (!revoked) { res.status(404).json({ error: 'Référence de secret introuvable.' }); return }
  await recordAuditEvent(req, {
    action: 'catalog.secret.revoke',
    targetType: 'service',
    targetId: secretRef.data,
    details: { secretRef: secretRef.data },
  })
  res.setHeader('Cache-Control', 'no-store')
  res.json({ revoked: true })
}))
