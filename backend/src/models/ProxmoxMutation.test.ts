import { describe, expect, it } from 'vitest'
import { ProxmoxMutation } from './ProxmoxMutation.js'

describe('ProxmoxMutation schema', () => {
  it('enforces a unique owner/server/route/key-hash scope', () => {
    const scopedIndex = ProxmoxMutation.schema.indexes().find(([keys, options]) =>
      Boolean(options.unique) && keys.ownerId === 1 && keys.serverId === 1 && keys.route === 1 && keys.keyHash === 1,
    )
    expect(scopedIndex).toBeDefined()
  })

  it('stores only hashed keys and bounded target/receipt metadata', () => {
    const paths = ProxmoxMutation.schema.paths
    expect(paths.keyHash).toBeDefined()
    expect(paths.requestDigest).toBeDefined()
    expect(paths.operationId).toBeDefined()
    expect(paths.state).toBeDefined()
    expect(paths.taskId).toBeDefined()
    expect(paths.tokenSecret).toBeUndefined()
    expect(paths.authorization).toBeUndefined()
    expect(paths.rawKey).toBeUndefined()
  })


  it('does not expire idempotency receipts automatically', () => {
    const ttlIndexes = ProxmoxMutation.schema.indexes().filter(([, options]) =>
      options.expireAfterSeconds !== undefined,
    )
    expect(ttlIndexes).toHaveLength(0)
  })

  it('keeps ambiguous dispatch state distinct from terminal states', () => {
    expect(ProxmoxMutation.schema.path('state').options.enum).toEqual([
      'reserved', 'dispatching', 'succeeded', 'rejected', 'unknown',
    ])
  })
})
