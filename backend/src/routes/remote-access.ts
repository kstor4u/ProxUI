import { Router } from 'express'
import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { env } from '../config/env.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { noStore } from '../middleware/no-store.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { RemoteAccessState } from '../models/RemoteAccessState.js'
import { recordAuditEvent } from '../services/audit/record.js'

export const remoteAccessRouter = Router()
remoteAccessRouter.use(noStore)

const updateSchema = z.object({ enabled: z.boolean() }).strict()

function gatewayTokenMatches(candidate: string | undefined): boolean {
  const expected = env.PROXUI_GATEWAY_TOKEN
  if (!expected || !candidate || candidate.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(candidate, 'utf8'), Buffer.from(expected, 'utf8'))
}

remoteAccessRouter.get('/', requireAdmin, asyncHandler(async (_req, res) => {
  const state = await RemoteAccessState.findOne({ key: 'proxui' }).lean()
  res.json({ enabled: state?.enabled ?? env.PROXUI_REMOTE_ACCESS_DEFAULT, available: Boolean(env.PROXUI_GATEWAY_TOKEN) })
}))

remoteAccessRouter.patch('/', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = updateSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'État d’accès distant invalide.' })
    return
  }
  if (!env.PROXUI_GATEWAY_TOKEN) {
    res.status(503).json({ error: 'Le contrôle SWAG n’est pas configuré par l’installateur.' })
    return
  }
  const state = await RemoteAccessState.findOneAndUpdate(
    { key: 'proxui' },
    { $set: { enabled: parsed.data.enabled }, $setOnInsert: { key: 'proxui' } },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
  ).lean()
  await recordAuditEvent(req, {
    action: 'security.remote_access.update',
    targetType: 'service',
    targetId: 'proxui-remote-access',
    targetLabel: 'ProxUI public access',
    details: { enabled: state?.enabled ?? parsed.data.enabled },
  })
  res.setHeader('Cache-Control', 'no-store')
  res.json({ enabled: state?.enabled ?? parsed.data.enabled, available: true })
}))

// Internal SWAG auth_request endpoint. It has no cookie/session access by design;
// the high-entropy shared token is injected only into SWAG's private vhost config.
remoteAccessRouter.get('/gateway-check', asyncHandler(async (req, res) => {
  const candidate = req.get('x-proxui-gateway-token')
  if (!gatewayTokenMatches(candidate)) {
    res.status(403).end()
    return
  }
  const state = await RemoteAccessState.findOne({ key: 'proxui' }).lean()
  if ((state?.enabled ?? env.PROXUI_REMOTE_ACCESS_DEFAULT) === true) res.status(204).end()
  else res.status(403).end()
}))
