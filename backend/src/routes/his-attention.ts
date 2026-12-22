import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { recordAuditEvent } from '../services/audit/record.js'
import {
  acknowledgeHisAttentionEvent,
  HisAttentionDecisionError,
  listHisAttentionEvents,
  reopenHisAttentionEvent,
} from '../services/his/attention-events.js'

export const hisAttentionRouter = Router()
hisAttentionRouter.use(requireAuth)

const listSchema = z.object({
  state: z.enum(['active', 'acknowledged', 'resolved', 'unknown']).optional(),
  severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).optional(),
  source: z.enum(['proxmox', 'his', 'backup', 'certificate', 'network', 'system']).optional(),
  freshness: z.enum(['fresh', 'stale', 'unknown']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
}).strict()

const decisionSchema = z.object({
  expectedLastObservedAt: z.string().datetime({ offset: true }),
}).strict()

hisAttentionRouter.get('/', asyncHandler(async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = listSchema.safeParse(req.query)
  if (!parsed.success) {
    res.status(400).json({ error: 'Filtres d’attention invalides.', issues: parsed.error.issues })
    return
  }
  const result = await listHisAttentionEvents(req.session.userId, parsed.data)
  res.setHeader('Cache-Control', 'no-store')
  res.json(result)
}))

async function decide(req: Parameters<typeof asyncHandler>[0] extends (req: infer R, ...args: never[]) => unknown ? R : never, res: Parameters<typeof asyncHandler>[0] extends (req: never, res: infer S, ...args: never[]) => unknown ? S : never, decision: 'acknowledge' | 'reopen') {
  if (!req.session.userId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const parsed = decisionSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Décision d’attention invalide.' }); return }
  try {
    const expected = new Date(parsed.data.expectedLastObservedAt)
    const event = decision === 'acknowledge'
      ? await acknowledgeHisAttentionEvent(req.session.userId, req.params.eventId, expected)
      : await reopenHisAttentionEvent(req.session.userId, req.params.eventId, expected)
    await recordAuditEvent(req, {
      action: decision === 'acknowledge' ? 'his.attention.acknowledge' : 'his.attention.reopen',
      targetType: 'his-attention-event',
      targetId: req.params.eventId,
      targetLabel: 'Événement d’attention opérateur',
      details: { decision, expectedLastObservedAt: parsed.data.expectedLastObservedAt },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.json({ event })
  } catch (error) {
    if (error instanceof HisAttentionDecisionError) {
      res.status(error.code === 'not_found' ? 404 : error.code === 'conflict' ? 409 : 400).json({ error: error.message })
      return
    }
    throw error
  }
}

hisAttentionRouter.post('/:eventId/acknowledge', requireAdmin, asyncHandler(async (req, res) => {
  await decide(req, res, 'acknowledge')
}))

hisAttentionRouter.post('/:eventId/reopen', requireAdmin, asyncHandler(async (req, res) => {
  await decide(req, res, 'reopen')
}))
