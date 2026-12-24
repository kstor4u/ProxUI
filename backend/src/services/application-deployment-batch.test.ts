import { describe, expect, it } from 'vitest'
import { findApplicationDeploymentBatchConflicts } from './application-deployment-batch.js'

const item = (overrides: Partial<{
  idempotencyKey: string
  serverId: string
  node: string
  guestId: number
}> = {}) => ({
  idempotencyKey: 'key-1',
  serverId: 'server-1',
  node: 'pve-1',
  guestId: 204,
  ...overrides,
})

describe('application deployment batch conflict guard', () => {
  it('accepts distinct targets with distinct idempotency keys', () => {
    expect(findApplicationDeploymentBatchConflicts([
      item(),
      item({ idempotencyKey: 'key-2', guestId: 205 }),
      item({ idempotencyKey: 'key-3', node: 'pve-2' }),
      item({ idempotencyKey: 'key-4', serverId: 'server-2' }),
    ])).toEqual([])
  })

  it('rejects duplicate target identities before scheduling', () => {
    expect(findApplicationDeploymentBatchConflicts([
      item(),
      item({ idempotencyKey: 'key-2' }),
    ])).toEqual([{ code: 'duplicate_target', firstIndex: 0, duplicateIndex: 1 }])
  })

  it('rejects reused idempotency keys even when targets differ', () => {
    expect(findApplicationDeploymentBatchConflicts([
      item(),
      item({ node: 'pve-2' }),
    ])).toEqual([{ code: 'duplicate_idempotency_key', firstIndex: 0, duplicateIndex: 1 }])
  })

  it('reports both conflicts deterministically when both identities repeat', () => {
    expect(findApplicationDeploymentBatchConflicts([
      item(),
      item(),
    ])).toEqual([
      { code: 'duplicate_target', firstIndex: 0, duplicateIndex: 1 },
      { code: 'duplicate_idempotency_key', firstIndex: 0, duplicateIndex: 1 },
    ])
  })
})
