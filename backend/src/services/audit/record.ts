import type { Request } from 'express'
import { AuditLog, type AuditAction } from '../../models/AuditLog.js'
import { User } from '../../models/User.js'

interface AuditEvent {
  action: AuditAction
  targetType: 'user' | 'server' | 'session' | 'guest' | 'service' | 'attention-event'
  targetId?: string
  targetLabel?: string
  details?: Record<string, string | number | boolean>
}

/**
 * Audit writes must never turn a completed business operation into an apparent
 * failure. Only explicitly supplied, non-secret metadata is persisted.
 */
export async function recordAuditEvent(req: Request, event: AuditEvent): Promise<void> {
  try {
    const actorId = req.session.userId
    const actor = actorId
      ? await User.findById(actorId).select('email').lean()
      : null

    await AuditLog.create({
      actorId,
      actorEmail: actor?.email ?? 'unknown',
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      targetLabel: event.targetLabel,
      details: event.details,
      ipAddress: req.ip,
    })
  } catch (error) {
    // Do not leak request data, tokens, or database details into application logs.
    console.error('Unable to persist audit event.')
  }
}
