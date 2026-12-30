import { createHash, randomUUID } from 'node:crypto'
import { ProxmoxMutation } from '../../models/ProxmoxMutation.js'
import { recordCriticalAuditEvent } from '../audit/record.js'

export type ProxmoxMutationState = 'reserved' | 'dispatching' | 'succeeded' | 'rejected' | 'unknown'

export interface ProxmoxMutationScope {
  ownerId: string
  serverId: string
  route: string
  operation: string
  target: { node: string; guestType: 'qemu' | 'lxc'; guestId: number }
}

export interface ProxmoxMutationReceipt {
  operationId: string
  state: ProxmoxMutationState
  responseStatus: number | null
  taskId: string | null
  errorCode: string | null
  reconciliation?: {
    effectState: 'verified_complete' | 'verified_no_effect'
    evidenceRef: string
    evidenceDigest: string
    note: string | null
    reviewedAt: string
    reviewedBy: string
  } | null
}

export type ProxmoxMutationReservation =
  | { kind: 'dispatch'; receipt: ProxmoxMutationReceipt }
  | { kind: 'in_progress'; receipt: ProxmoxMutationReceipt }
  | { kind: 'replay'; receipt: ProxmoxMutationReceipt }
  | { kind: 'unknown'; receipt: ProxmoxMutationReceipt }
  | { kind: 'conflict' }

export class ProxmoxIdempotencyError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message)
    this.name = 'ProxmoxIdempotencyError'
  }
}

export function validateIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{16,128}$/.test(value)) {
    throw new ProxmoxIdempotencyError('En-tête Idempotency-Key invalide.', 400)
  }
  return value
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      throw new ProxmoxIdempotencyError('Paramètres de mutation non canoniques.', 400)
    }
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>).sort()
        .map((key) => [key, canonicalValue((value as Record<string, unknown>)[key])]),
    )
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new ProxmoxIdempotencyError('Paramètres numériques non valides.', 400)
  }
  if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    throw new ProxmoxIdempotencyError('Paramètres de mutation non sérialisables.', 400)
  }
  return value
}

export function digestProxmoxMutation(value: unknown): string {
  const serialized = JSON.stringify(canonicalValue(value))
  if (typeof serialized !== 'string') throw new ProxmoxIdempotencyError('Paramètres de mutation non sérialisables.', 400)
  return createHash('sha256').update(serialized).digest('hex')
}

function keyDigest(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex')
}

function toReceipt(record: {
  operationId: string
  state: ProxmoxMutationState
  responseStatus?: number | null
  taskId?: string | null
  errorCode?: string | null
  reconciliation?: {
    effectState?: 'verified_complete' | 'verified_no_effect' | null
    evidenceRef?: string | null
    evidenceDigest?: string | null
    note?: string | null
    reviewedAt?: Date | string | null
    reviewedBy?: { toString(): string } | string | null
  } | null
}): ProxmoxMutationReceipt {
  const reconciliation = record.reconciliation
  return {
    operationId: record.operationId,
    state: record.state,
    responseStatus: record.responseStatus ?? null,
    taskId: record.taskId ?? null,
    errorCode: record.errorCode ?? null,
    reconciliation: reconciliation?.effectState && reconciliation.evidenceRef && reconciliation.evidenceDigest
      ? {
          effectState: reconciliation.effectState,
          evidenceRef: reconciliation.evidenceRef,
          evidenceDigest: reconciliation.evidenceDigest,
          note: reconciliation.note ?? null,
          reviewedAt: reconciliation.reviewedAt instanceof Date
            ? reconciliation.reviewedAt.toISOString()
            : String(reconciliation.reviewedAt ?? ''),
          reviewedBy: String(reconciliation.reviewedBy ?? ''),
        }
      : null,
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 11000)
}

/**
 * Reserve a mutation key durably, then CAS reserved -> dispatching before any
 * upstream call. A process crash after dispatching is deliberately ambiguous:
 * it must be reconciled, never dispatched again automatically.
 */
export async function reserveProxmoxMutation(
  scope: ProxmoxMutationScope,
  rawKey: unknown,
  request: unknown,
): Promise<ProxmoxMutationReservation> {
  const key = validateIdempotencyKey(rawKey)
  const keyHash = keyDigest(key)
  const requestDigest = digestProxmoxMutation({ scope, request })
  const filter = {
    ownerId: scope.ownerId,
    serverId: scope.serverId,
    route: scope.route,
    keyHash,
  }

  try {
    await ProxmoxMutation.updateOne(filter, {
      $setOnInsert: {
        operationId: randomUUID(),
        ...scope,
        keyHash,
        requestDigest,
        state: 'reserved',
      },
    }, { upsert: true })
  } catch (error) {
    // A concurrent upsert can win the unique-key race. Read the winner below;
    // all other persistence errors fail closed and must prevent dispatch.
    if (!isDuplicateKeyError(error)) throw error
  }

  const existing = await ProxmoxMutation.findOne(filter).lean()
  if (!existing) throw new Error('Mutation reservation could not be read after persistence.')
  if (existing.requestDigest !== requestDigest) return { kind: 'conflict' }

  if (existing.state === 'succeeded' || existing.state === 'rejected') {
    return { kind: 'replay', receipt: toReceipt(existing) }
  }
  if (existing.state === 'unknown') return { kind: 'unknown', receipt: toReceipt(existing) }
  if (existing.state === 'dispatching') return { kind: 'in_progress', receipt: toReceipt(existing) }

  const claimed = await ProxmoxMutation.findOneAndUpdate(
    { _id: existing._id, state: 'reserved', requestDigest },
    { $set: { state: 'dispatching', dispatchStartedAt: new Date() } },
    { new: true },
  ).lean()

  if (claimed) return { kind: 'dispatch', receipt: toReceipt(claimed) }

  const latest = await ProxmoxMutation.findOne(filter).lean()
  if (!latest) throw new Error('Mutation reservation disappeared before dispatch.')
  if (latest.requestDigest !== requestDigest) return { kind: 'conflict' }
  if (latest.state === 'succeeded' || latest.state === 'rejected') return { kind: 'replay', receipt: toReceipt(latest) }
  if (latest.state === 'unknown') return { kind: 'unknown', receipt: toReceipt(latest) }
  return { kind: 'in_progress', receipt: toReceipt(latest) }
}

export async function completeProxmoxMutation(
  operationId: string,
  result: { responseStatus: number; taskId?: string },
): Promise<void> {
  if (!Number.isInteger(result.responseStatus) || result.responseStatus < 200 || result.responseStatus > 299) {
    throw new ProxmoxIdempotencyError('Statut de succès de reçu invalide.', 400)
  }
  if (result.taskId !== undefined && !/^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(result.taskId)) {
    throw new ProxmoxIdempotencyError('Identifiant de tâche de reçu invalide.', 400)
  }
  const updated = await ProxmoxMutation.updateOne(
    { operationId, state: 'dispatching' },
    { $set: { state: 'succeeded', responseStatus: result.responseStatus, taskId: result.taskId ?? null, completedAt: new Date() } },
  )
  if (updated.modifiedCount !== 1) throw new Error('Mutation receipt state transition was not applied.')
}

export async function rejectProxmoxMutation(
  operationId: string,
  result: { responseStatus: number; errorCode: string },
): Promise<void> {
  if (!Number.isInteger(result.responseStatus) || result.responseStatus < 400 || result.responseStatus > 599 ||
      !/^[a-z0-9_.-]{1,80}$/i.test(result.errorCode)) {
    throw new ProxmoxIdempotencyError('Reçu de rejet définitif invalide.', 400)
  }
  const updated = await ProxmoxMutation.updateOne(
    { operationId, state: 'dispatching' },
    { $set: { state: 'rejected', responseStatus: result.responseStatus, errorCode: result.errorCode, completedAt: new Date() } },
  )
  if (updated.modifiedCount !== 1) throw new Error('Mutation rejection state transition was not applied.')
}

export async function markProxmoxMutationUnknown(operationId: string, errorCode: string, taskId?: string): Promise<void> {
  if (!/^[a-z0-9_.-]{1,80}$/i.test(errorCode)) throw new ProxmoxIdempotencyError('Code d’incertitude invalide.', 400)
  if (taskId !== undefined && !/^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(taskId)) {
    throw new ProxmoxIdempotencyError('Identifiant de tâche de reçu invalide.', 400)
  }
  await ProxmoxMutation.updateOne(
    { operationId, state: 'dispatching' },
    { $set: { state: 'unknown', errorCode, completedAt: new Date(), ...(taskId ? { taskId } : {}) } },
  )
}


export type ProxmoxMutationExecution<T> =
  | { kind: 'completed'; receipt: ProxmoxMutationReceipt; result: T }
  | Exclude<ProxmoxMutationReservation, { kind: 'dispatch' }>

export async function executeProxmoxMutation<T extends { responseStatus: number; taskId?: string }>(
  scope: ProxmoxMutationScope,
  rawKey: unknown,
  request: unknown,
  dispatch: () => Promise<T>,
): Promise<ProxmoxMutationExecution<T>> {
  const reservation = await reserveProxmoxMutation(scope, rawKey, request)
  if (reservation.kind !== 'dispatch') return reservation

  try {
    await recordCriticalAuditEvent({
      actorId: scope.ownerId,
      action: 'proxmox.mutation.intent',
      targetType: 'guest',
      targetId: String(scope.target.guestId),
      targetLabel: scope.target.node + '/' + scope.target.guestType + '/' + scope.target.guestId,
      details: {
        operationId: reservation.receipt.operationId,
        operation: scope.operation,
        route: scope.route,
        stage: 'dispatch_intent',
      },
    })
  } catch {
    // No upstream request has been sent yet: persist a terminal local rejection.
    await rejectProxmoxMutation(reservation.receipt.operationId, {
      responseStatus: 503,
      errorCode: 'audit_persistence_failed',
    })
    throw new ProxmoxIdempotencyError('La trace de sécurité n’a pas pu être enregistrée ; aucune mutation n’a été envoyée.', 503)
  }

  let result: T
  try {
    result = await dispatch()
  } catch (error) {
    const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0
    if (status >= 400 && status < 500) {
      await rejectProxmoxMutation(reservation.receipt.operationId, {
        responseStatus: status,
        errorCode: 'upstream_rejected',
      })
    } else {
      await markProxmoxMutationUnknown(reservation.receipt.operationId, 'upstream_outcome_unknown')
    }
    throw error
  }

  try {
    await completeProxmoxMutation(reservation.receipt.operationId, result)
  } catch (error) {
    // The upstream may already have accepted the request. Preserve a valid UPID
    // so an operator can reconcile the task without ever redispatching it.
    const taskId = result.taskId && /^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(result.taskId)
      ? result.taskId
      : undefined
    await markProxmoxMutationUnknown(reservation.receipt.operationId, 'upstream_outcome_unknown', taskId)
    throw error
  }

  return {
    kind: 'completed',
    receipt: {
      ...reservation.receipt,
      state: 'succeeded',
      responseStatus: result.responseStatus,
      taskId: result.taskId ?? null,
    },
    result,
  }
}

export async function recordProxmoxMutationReconciliation(
  ownerId: string,
  serverId: string,
  operationId: string,
  reviewerId: string,
  input: {
    effectState: 'verified_complete' | 'verified_no_effect'
    evidenceRef: string
    evidenceDigest: string
    note?: string
  },
): Promise<ProxmoxMutationReceipt | null> {
  let evidenceUrl: URL
  try {
    evidenceUrl = new URL(input.evidenceRef)
  } catch {
    throw new ProxmoxIdempotencyError('Preuve de réconciliation invalide.', 400)
  }
  if (evidenceUrl.protocol !== 'https:' || evidenceUrl.username || evidenceUrl.password || evidenceUrl.search || evidenceUrl.hash || input.evidenceRef.length > 512 ||
      !/^[0-9a-f]{64}$/.test(input.evidenceDigest) ||
      (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 1000))) {
    throw new ProxmoxIdempotencyError('Preuve de réconciliation invalide.', 400)
  }
  const reviewedAt = new Date()
  const updated = await ProxmoxMutation.findOneAndUpdate(
    { ownerId, serverId, operationId, state: 'unknown', 'reconciliation.effectState': null },
    { $set: {
      reconciliation: {
        effectState: input.effectState,
        evidenceRef: input.evidenceRef,
        evidenceDigest: input.evidenceDigest,
        note: input.note?.trim() || null,
        reviewedBy: reviewerId,
        reviewedAt,
      },
    } },
    { new: true },
  ).lean()
  if (updated) return toReceipt(updated)
  const existing = await ProxmoxMutation.findOne({ ownerId, serverId, operationId }).lean()
  if (!existing) return null
  throw new ProxmoxIdempotencyError('Cette opération n’est plus réconciliable ou possède déjà une décision.', 409)
}

export async function getProxmoxMutationReceipt(
  ownerId: string,
  serverId: string,
  operationId: string,
): Promise<ProxmoxMutationReceipt | null> {
  const record = await ProxmoxMutation.findOne({ ownerId, serverId, operationId })
    .select('operationId state responseStatus taskId errorCode reconciliation')
    .lean()
  return record ? toReceipt(record) : null
}

export async function listUnknownProxmoxMutationReceipts(
  ownerId: string,
  serverId: string,
  limit = 50,
): Promise<ProxmoxMutationReceipt[]> {
  const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)))
  const records = await ProxmoxMutation.find({ ownerId, serverId, state: 'unknown' })
    .sort({ dispatchStartedAt: -1 })
    .limit(boundedLimit)
    .select('operationId state responseStatus taskId errorCode reconciliation')
    .lean()
  return records.map(toReceipt)
}
