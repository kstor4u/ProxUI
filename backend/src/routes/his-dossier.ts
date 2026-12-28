import { readFile } from 'node:fs/promises'
import { Router } from 'express'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { HisAttentionEvent } from '../models/HisAttentionEvent.js'
import { HisStatusObservation } from '../models/HisStatusObservation.js'
import { ProxmoxTask } from '../models/ProxmoxTask.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { buildHisOperationsDossier, DOSSIER_LIMIT, inspectHisOperationsDossier } from '../services/his/operations-dossier.js'

export const hisDossierRouter = Router()
hisDossierRouter.use(requireAuth, requireAdmin)

async function proxuiVersion(): Promise<string> {
  try {
    return String(JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version ?? 'unknown')
  } catch {
    return 'unknown'
  }
}

hisDossierRouter.get('/', asyncHandler(async (req, res) => {
  const ownerId = req.session.userId!
  const [observations, tasks, events] = await Promise.all([
    HisStatusObservation.find({ ownerId }).sort({ observedAt: -1 }).limit(DOSSIER_LIMIT + 1).lean(),
    ProxmoxTask.find({ ownerId }).sort({ createdAt: -1 }).limit(DOSSIER_LIMIT + 1).lean(),
    HisAttentionEvent.find({ ownerId }).sort({ lastObservedAt: -1 }).limit(DOSSIER_LIMIT + 1).lean(),
  ])
  const dossier = buildHisOperationsDossier({ proxuiVersion: await proxuiVersion(), observations, tasks, events })
  await recordAuditEvent(req, { action: 'his.dossier.export', targetType: 'service', targetId: 'operations-dossier' })
  res.setHeader('Cache-Control', 'no-store')
  res.json(dossier)
}))

hisDossierRouter.post('/inspect', asyncHandler(async (req, res) => {
  const result = inspectHisOperationsDossier(req.body)
  res.setHeader('Cache-Control', 'no-store')
  res.status(result.valid ? 200 : 400).json(result.valid ? result : { ...result, error: 'Dossier invalide ou de version non prise en charge.' })
}))
