import type { Request } from 'express'
import { AuditLog, type AuditAction } from '../../models/AuditLog.js'
import { User } from '../../models/User.js'

interface AuditEvent {
  action: AuditAction
  targetType: 'user' | 'server' | 'session' | 'guest' | 'service' | 'attention-event' | 'backup'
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


/**
 * Critical actions must not be dispatched unless their audit intent is durable.
 * Unlike recordAuditEvent(), this function deliberately propagates persistence errors.
 */
export async function recordCriticalAuditEvent(input: {
  actorId: string
  action: AuditAction
  targetType: 'user' | 'server' | 'session' | 'guest' | 'service' | 'attention-event' | 'backup'
  targetId?: string
  targetLabel?: string
  details?: Record<string, string | number | boolean>
}): Promise<void> {
  const actor = await User.findById(input.actorId).select('email').lean()
  if (!actor?.email) throw new Error('Critical audit actor could not be resolved.')
  await AuditLog.create({
    actorId: input.actorId,
    actorEmail: actor.email,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    targetLabel: input.targetLabel,
    details: input.details,
  })
}
