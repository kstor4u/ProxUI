import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../audit/record.js', () => ({ recordCriticalAuditEvent: vi.fn() }))

vi.mock('../../models/ProxmoxMutation.js', () => ({
  ProxmoxMutation: {
    updateOne: vi.fn(),
    findOne: vi.fn(),
    find: vi.fn(),
    findOneAndUpdate: vi.fn(),
  },
}))

import { ProxmoxMutation } from '../../models/ProxmoxMutation.js'
import { recordCriticalAuditEvent } from '../audit/record.js'
import {
  digestProxmoxMutation,
  executeProxmoxMutation,
  getProxmoxMutationReceipt,
  reserveProxmoxMutation,
  recordProxmoxMutationReconciliation,
  listUnknownProxmoxMutationReceipts,
  markProxmoxMutationUnknown,
  validateIdempotencyKey,
} from './idempotency.js'

const scope = {
  ownerId: '507f1f77bcf86cd799439011',
  serverId: '507f191e810c19729de860ea',
  route: '/servers/:id/guests/:node/:type/:vmid/actions',
  operation: 'guest.start',
  target: { node: 'pve-1', guestType: 'qemu' as const, guestId: 100 },
}
const key = 'x'.repeat(32)

function query<T>(value: T) {
  const result = {
    select: vi.fn(),
    sort: vi.fn(),
    limit: vi.fn(),
    lean: vi.fn().mockResolvedValue(value),
  }
  result.select.mockReturnValue(result)
  result.sort.mockReturnValue(result)
  result.limit.mockReturnValue(result)
  return result
}

function record(overrides: Record<string, unknown> = {}) {
  return {
    _id: '507f1f77bcf86cd799439099',
    operationId: 'e3b2a1c0-7f6e-4d5c-8b9a-0123456789ab',
    requestDigest: digestProxmoxMutation({ scope, request: { action: 'start' } }),
    state: 'reserved',
    responseStatus: null,
    taskId: null,
    errorCode: null,
    ...overrides,
  }
}

describe('Proxmox mutation idempotency primitives', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(recordCriticalAuditEvent).mockResolvedValue(undefined)
  })

  it('persists a critical audit intent before any upstream dispatch', async () => {
    const created = record()
    vi.mocked(ProxmoxMutation.updateOne)
      .mockResolvedValueOnce({ upsertedCount: 1 } as never)
      .mockResolvedValueOnce({ modifiedCount: 1 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(created) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query({ ...created, state: 'dispatching' }) as never)
    const order: string[] = []
    vi.mocked(recordCriticalAuditEvent).mockImplementation(async () => { order.push('audit') })
    await executeProxmoxMutation(scope, key, { action: 'start' }, async () => {
      order.push('dispatch')
      return { responseStatus: 202, taskId: 'UPID:pve-1:abc' }
    })
    expect(order).toEqual(['audit', 'dispatch'])
    expect(recordCriticalAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'proxmox.mutation.intent',
      targetType: 'guest',
      details: expect.objectContaining({ stage: 'dispatch_intent', operationId: created.operationId }),
    }))
  })

  it('fails closed without dispatch when critical audit persistence fails', async () => {
    const created = record()
    vi.mocked(ProxmoxMutation.updateOne)
      .mockResolvedValueOnce({ upsertedCount: 1 } as never)
      .mockResolvedValueOnce({ modifiedCount: 1 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(created) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query({ ...created, state: 'dispatching' }) as never)
    vi.mocked(recordCriticalAuditEvent).mockRejectedValue(new Error('database unavailable'))
    const dispatch = vi.fn(async () => ({ responseStatus: 202, taskId: 'UPID:pve-1:abc' }))
    await expect(executeProxmoxMutation(scope, key, { action: 'start' }, dispatch))
      .rejects.toMatchObject({ status: 503 })
    expect(dispatch).not.toHaveBeenCalled()
    expect(ProxmoxMutation.updateOne).toHaveBeenLastCalledWith(
      { operationId: created.operationId, state: 'dispatching' },
      expect.objectContaining({ $set: expect.objectContaining({ state: 'rejected', responseStatus: 503, errorCode: 'audit_persistence_failed' }) }),
    )
  })

  it('accepts only visible ASCII keys between 16 and 128 characters', () => {
    expect(validateIdempotencyKey(key)).toBe(key)
    for (const invalid of [undefined, null, '', 'short', 'contains spaces 123', 'non-ascii-é-123456', 'x'.repeat(129)]) {
      expect(() => validateIdempotencyKey(invalid)).toThrow()
    }
  })

  it('digests object keys deterministically while preserving array order', () => {
    expect(digestProxmoxMutation({ b: 2, a: { y: true, x: 1 } }))
      .toBe(digestProxmoxMutation({ a: { x: 1, y: true }, b: 2 }))
    expect(digestProxmoxMutation({ items: [1, 2] })).not.toBe(digestProxmoxMutation({ items: [2, 1] }))
  })

  it('rejects non-JSON values instead of producing ambiguous digests', () => {
    expect(() => digestProxmoxMutation({ value: Number.NaN })).toThrow()
    expect(() => digestProxmoxMutation({ value: 1n })).toThrow()
  })

  it('atomically claims a new reservation before returning dispatch permission', async () => {
    const created = record()
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 1 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(created) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query({ ...created, state: 'dispatching' }) as never)

    const result = await reserveProxmoxMutation(scope, key, { action: 'start' })

    expect(result).toMatchObject({ kind: 'dispatch', receipt: { state: 'dispatching' } })
    expect(ProxmoxMutation.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: scope.ownerId, serverId: scope.serverId, route: scope.route }),
      expect.objectContaining({ $setOnInsert: expect.objectContaining({ state: 'reserved', requestDigest: expect.any(String), keyHash: expect.any(String) }) }),
      { upsert: true },
    )
    expect(ProxmoxMutation.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: created._id, state: 'reserved', requestDigest: created.requestDigest },
      { $set: { state: 'dispatching', dispatchStartedAt: expect.any(Date) } },
      { new: true },
    )
  })

  it('returns in-progress and never claims a second dispatch for an existing dispatching key', async () => {
    const existing = record({ state: 'dispatching' })
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 0 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(existing) as never)

    await expect(reserveProxmoxMutation(scope, key, { action: 'start' }))
      .resolves.toMatchObject({ kind: 'in_progress', receipt: { state: 'dispatching' } })
    expect(ProxmoxMutation.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('returns stored success as a replay without a new dispatch', async () => {
    const existing = record({ state: 'succeeded', responseStatus: 202, taskId: 'UPID:pve-1:abc' })
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 0 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(existing) as never)

    await expect(reserveProxmoxMutation(scope, key, { action: 'start' }))
      .resolves.toMatchObject({ kind: 'replay', receipt: { state: 'succeeded', responseStatus: 202, taskId: 'UPID:pve-1:abc' } })
    expect(ProxmoxMutation.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('returns unknown without replay when an earlier dispatch has an ambiguous outcome', async () => {
    const existing = record({ state: 'unknown', errorCode: 'transport_timeout' })
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 0 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(existing) as never)

    await expect(reserveProxmoxMutation(scope, key, { action: 'start' }))
      .resolves.toMatchObject({ kind: 'unknown', receipt: { state: 'unknown', errorCode: 'transport_timeout' } })
    expect(ProxmoxMutation.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('rejects reuse of the same scoped key for a different validated request', async () => {
    const existing = record()
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 0 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(existing) as never)

    await expect(reserveProxmoxMutation(scope, key, { action: 'reboot' })).resolves.toEqual({ kind: 'conflict' })
    expect(ProxmoxMutation.findOneAndUpdate).not.toHaveBeenCalled()
  })


  it('persists a success receipt before returning the completed mutation result', async () => {
    const created = record()
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 1, modifiedCount: 1 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(created) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query({ ...created, state: 'dispatching' }) as never)
    const dispatch = vi.fn().mockResolvedValue({ responseStatus: 202, taskId: 'UPID:pve-1:abc' })

    const result = await executeProxmoxMutation(scope, key, { action: 'start' }, dispatch)

    expect(result).toMatchObject({
      kind: 'completed',
      receipt: { state: 'succeeded', responseStatus: 202, taskId: 'UPID:pve-1:abc' },
      result: { responseStatus: 202, taskId: 'UPID:pve-1:abc' },
    })
    expect(dispatch).toHaveBeenCalledOnce()
    expect(ProxmoxMutation.updateOne).toHaveBeenCalledTimes(2)
    expect(ProxmoxMutation.updateOne).toHaveBeenLastCalledWith(
      { operationId: created.operationId, state: 'dispatching' },
      { $set: expect.objectContaining({ state: 'succeeded', responseStatus: 202, taskId: 'UPID:pve-1:abc' }) },
    )
  })

  it('rejects invalid UPIDs when recording an unknown receipt', async () => {
    await expect(markProxmoxMutationUnknown('operation-1', 'upstream_outcome_unknown', 'not-a-upid'))
      .rejects.toMatchObject({ status: 400 })
    expect(ProxmoxMutation.updateOne).not.toHaveBeenCalled()
  })

  it('marks an ambiguous upstream failure unknown and never retries it', async () => {
    const created = record()
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 1, modifiedCount: 1 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(created) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query({ ...created, state: 'dispatching' }) as never)
    const failure = Object.assign(new Error('timeout'), { status: 503 })
    const dispatch = vi.fn().mockRejectedValue(failure)

    await expect(executeProxmoxMutation(scope, key, { action: 'start' }, dispatch)).rejects.toBe(failure)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(ProxmoxMutation.updateOne).toHaveBeenLastCalledWith(
      { operationId: created.operationId, state: 'dispatching' },
      { $set: expect.objectContaining({ state: 'unknown', errorCode: 'upstream_outcome_unknown' }) },
    )
  })

  it('stores definitive upstream 4xx responses as rejected receipts', async () => {
    const created = record()
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 1, modifiedCount: 1 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(created) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query({ ...created, state: 'dispatching' }) as never)
    const failure = Object.assign(new Error('forbidden'), { status: 403 })

    await expect(executeProxmoxMutation(scope, key, { action: 'start' }, async () => { throw failure })).rejects.toBe(failure)
    expect(ProxmoxMutation.updateOne).toHaveBeenLastCalledWith(
      { operationId: created.operationId, state: 'dispatching' },
      { $set: expect.objectContaining({ state: 'rejected', responseStatus: 403, errorCode: 'upstream_rejected' }) },
    )
  })


  it('recovers the winning reservation after a concurrent unique-index upsert race', async () => {
    const existing = record({ state: 'dispatching' })
    vi.mocked(ProxmoxMutation.updateOne).mockRejectedValue({ code: 11000 })
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(existing) as never)

    await expect(reserveProxmoxMutation(scope, key, { action: 'start' }))
      .resolves.toMatchObject({ kind: 'in_progress', receipt: { operationId: existing.operationId } })
    expect(ProxmoxMutation.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('looks up receipts using both authenticated owner and exact server scope', async () => {
    const existing = record({ state: 'succeeded', responseStatus: 200 })
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(existing) as never)

    await expect(getProxmoxMutationReceipt(scope.ownerId, scope.serverId, existing.operationId))
      .resolves.toMatchObject({ operationId: existing.operationId, state: 'succeeded', responseStatus: 200 })
    expect(ProxmoxMutation.findOne).toHaveBeenCalledWith({
      ownerId: scope.ownerId,
      serverId: scope.serverId,
      operationId: existing.operationId,
    })
  })


  it('does not dispatch when the durable reserved-to-dispatching write fails', async () => {
    const created = record()
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 1 } as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(created) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue({ lean: vi.fn().mockRejectedValue(new Error('compare-and-set unavailable')) } as never)
    const dispatch = vi.fn().mockResolvedValue({ responseStatus: 202, taskId: 'UPID:pve-1:abc' })

    await expect(executeProxmoxMutation(scope, key, { action: 'start' }, dispatch))
      .rejects.toThrow('compare-and-set unavailable')
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('turns a lost success receipt into unknown and blocks the same key from dispatching again', async () => {
    const created = record()
    const unknown = record({ state: 'unknown', errorCode: 'upstream_outcome_unknown', taskId: 'UPID:pve-1:abc' })
    const receiptFailure = new Error('receipt database write failed')
    vi.mocked(ProxmoxMutation.updateOne)
      .mockResolvedValueOnce({ upsertedCount: 1 } as never)
      .mockRejectedValueOnce(receiptFailure)
      .mockResolvedValueOnce({ modifiedCount: 1 } as never)
      .mockResolvedValueOnce({ upsertedCount: 0 } as never)
    vi.mocked(ProxmoxMutation.findOne)
      .mockReturnValueOnce(query(created) as never)
      .mockReturnValueOnce(query(unknown) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query({ ...created, state: 'dispatching' }) as never)
    const dispatch = vi.fn().mockResolvedValue({ responseStatus: 202, taskId: 'UPID:pve-1:abc' })

    await expect(executeProxmoxMutation(scope, key, { action: 'start' }, dispatch)).rejects.toBe(receiptFailure)
    await expect(reserveProxmoxMutation(scope, key, { action: 'start' }))
      .resolves.toMatchObject({ kind: 'unknown', receipt: { state: 'unknown' } })
    expect(dispatch).toHaveBeenCalledOnce()
    expect(ProxmoxMutation.updateOne).toHaveBeenNthCalledWith(
      3,
      { operationId: created.operationId, state: 'dispatching' },
      { $set: expect.objectContaining({ state: 'unknown', errorCode: 'upstream_outcome_unknown', taskId: 'UPID:pve-1:abc' }) },
    )
    expect(ProxmoxMutation.findOneAndUpdate).toHaveBeenCalledOnce()
  })

  it('keeps dispatching blocked when even the unknown-state write is unavailable', async () => {
    const created = record()
    const stillDispatching = record({ state: 'dispatching' })
    const receiptFailure = new Error('receipt database write failed')
    const unknownFailure = new Error('unknown-state database write failed')
    vi.mocked(ProxmoxMutation.updateOne)
      .mockResolvedValueOnce({ upsertedCount: 1 } as never)
      .mockRejectedValueOnce(receiptFailure)
      .mockRejectedValueOnce(unknownFailure)
      .mockResolvedValueOnce({ upsertedCount: 0 } as never)
    vi.mocked(ProxmoxMutation.findOne)
      .mockReturnValueOnce(query(created) as never)
      .mockReturnValueOnce(query(stillDispatching) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query({ ...created, state: 'dispatching' }) as never)
    const dispatch = vi.fn().mockResolvedValue({ responseStatus: 202, taskId: 'UPID:pve-1:abc' })

    await expect(executeProxmoxMutation(scope, key, { action: 'start' }, dispatch)).rejects.toBe(unknownFailure)
    await expect(reserveProxmoxMutation(scope, key, { action: 'start' }))
      .resolves.toMatchObject({ kind: 'in_progress', receipt: { state: 'dispatching' } })
    expect(dispatch).toHaveBeenCalledOnce()
    expect(ProxmoxMutation.findOneAndUpdate).toHaveBeenCalledOnce()
  })

  it('fails closed on database reservation errors before reading or dispatching', async () => {
    vi.mocked(ProxmoxMutation.updateOne).mockRejectedValue(new Error('database unavailable'))

    await expect(reserveProxmoxMutation(scope, key, { action: 'start' })).rejects.toThrow('database unavailable')
    expect(ProxmoxMutation.findOne).not.toHaveBeenCalled()
    expect(ProxmoxMutation.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('fails closed when another concurrent request wins the reserved-to-dispatching compare-and-set', async () => {
    const existing = record()
    const inProgress = record({ state: 'dispatching' })
    vi.mocked(ProxmoxMutation.updateOne).mockResolvedValue({ upsertedCount: 0 } as never)
    vi.mocked(ProxmoxMutation.findOne)
      .mockReturnValueOnce(query(existing) as never)
      .mockReturnValueOnce(query(inProgress) as never)
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query(null) as never)

    await expect(reserveProxmoxMutation(scope, key, { action: 'start' }))
      .resolves.toMatchObject({ kind: 'in_progress', receipt: { state: 'dispatching' } })
  })
})


describe('Proxmox mutation receipt reconciliation', () => {
  beforeEach(() => vi.clearAllMocks())

  it('records one admin evidence decision without changing unknown dispatch state', async () => {
    const reconciled = record({
      state: 'unknown',
      reconciliation: {
        effectState: 'verified_complete',
        evidenceRef: 'https://evidence.example/review/123',
        evidenceDigest: 'a'.repeat(64),
        note: 'UPID retrouvé dans les tâches Proxmox',
        reviewedBy: scope.ownerId,
        reviewedAt: new Date('2026-12-24T00:00:00.000Z'),
      },
    })
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query(reconciled) as never)

    const result = await recordProxmoxMutationReconciliation(
      scope.ownerId, scope.serverId, reconciled.operationId, scope.ownerId,
      {
        effectState: 'verified_complete',
        evidenceRef: 'https://evidence.example/review/123',
        evidenceDigest: 'a'.repeat(64),
        note: 'UPID retrouvé dans les tâches Proxmox',
      },
    )

    expect(result).toMatchObject({
      state: 'unknown',
      reconciliation: { effectState: 'verified_complete', evidenceDigest: 'a'.repeat(64), reviewedBy: scope.ownerId },
    })
    expect(ProxmoxMutation.findOneAndUpdate).toHaveBeenCalledWith(
      { ownerId: scope.ownerId, serverId: scope.serverId, operationId: reconciled.operationId, state: 'unknown', 'reconciliation.effectState': null },
      { $set: { reconciliation: expect.objectContaining({ effectState: 'verified_complete', reviewedBy: scope.ownerId }) } },
      { new: true },
    )
  })

  it('rejects non-HTTPS evidence and malformed digests before persistence', async () => {
    await expect(recordProxmoxMutationReconciliation(scope.ownerId, scope.serverId, 'op', scope.ownerId, {
      effectState: 'verified_no_effect', evidenceRef: 'http://evidence.example/1', evidenceDigest: 'a'.repeat(64),
    })).rejects.toThrow()
    await expect(recordProxmoxMutationReconciliation(scope.ownerId, scope.serverId, 'op', scope.ownerId, {
      effectState: 'verified_no_effect', evidenceRef: 'https://evidence.example/1', evidenceDigest: 'bad',
    })).rejects.toThrow()
    await expect(recordProxmoxMutationReconciliation(scope.ownerId, scope.serverId, 'op', scope.ownerId, {
      effectState: 'verified_no_effect', evidenceRef: 'https://user:secret@evidence.example/1', evidenceDigest: 'a'.repeat(64),
    })).rejects.toThrow()
    await expect(recordProxmoxMutationReconciliation(scope.ownerId, scope.serverId, 'op', scope.ownerId, {
      effectState: 'verified_no_effect', evidenceRef: 'https://evidence.example/1?token=secret', evidenceDigest: 'a'.repeat(64),
    })).rejects.toThrow()
    expect(ProxmoxMutation.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('uses compare-and-set so an existing reconciliation cannot be overwritten', async () => {
    vi.mocked(ProxmoxMutation.findOneAndUpdate).mockReturnValue(query(null) as never)
    vi.mocked(ProxmoxMutation.findOne).mockReturnValue(query(record({ state: 'unknown' })) as never)

    await expect(recordProxmoxMutationReconciliation(scope.ownerId, scope.serverId, 'op', scope.ownerId, {
      effectState: 'verified_no_effect', evidenceRef: 'https://evidence.example/1', evidenceDigest: 'b'.repeat(64),
    })).rejects.toMatchObject({ status: 409 })
    expect(ProxmoxMutation.findOneAndUpdate).toHaveBeenCalledOnce()
  })
})


describe('Proxmox unknown receipt queue', () => {
  beforeEach(() => vi.clearAllMocks())

  it('lists only owner/server-scoped unknown receipts with a bounded limit', async () => {
    const unknown = record({ state: 'unknown', errorCode: 'upstream_outcome_unknown', taskId: 'UPID:pve-1:abc' })
    const pending = query([unknown])
    vi.mocked(ProxmoxMutation.find).mockReturnValue(pending as never)

    await expect(listUnknownProxmoxMutationReceipts(scope.ownerId, scope.serverId, 500))
      .resolves.toMatchObject([{ operationId: unknown.operationId, state: 'unknown', taskId: 'UPID:pve-1:abc' }])
    expect(ProxmoxMutation.find).toHaveBeenCalledWith({
      ownerId: scope.ownerId,
      serverId: scope.serverId,
      state: 'unknown',
    })
    expect(pending.sort).toHaveBeenCalledWith({ dispatchStartedAt: -1 })
    expect(pending.limit).toHaveBeenCalledWith(100)
  })
})
