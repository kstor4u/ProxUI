import { describe, expect, it } from 'vitest'
import { getSocketUserId, hasActiveSocketUser } from './auth.js'

describe('getSocketUserId', () => {
  it('returns the authenticated session user id', () => {
    expect(getSocketUserId({ userId: 'user-123' })).toBe('user-123')
  })

  it('rejects a missing session', () => {
    expect(getSocketUserId(undefined)).toBeNull()
  })

  it('rejects a missing user id', () => {
    expect(getSocketUserId({})).toBeNull()
  })

  it('rejects an empty or whitespace-only user id', () => {
    expect(getSocketUserId({ userId: '' })).toBeNull()
    expect(getSocketUserId({ userId: '   ' })).toBeNull()
  })
})

describe('hasActiveSocketUser', () => {
  it('accepts an existing account with the same session version', async () => {
    await expect(hasActiveSocketUser('user-123', 2, async () => ({ sessionVersion: 2 }))).resolves.toBe(true)
  })

  it('rejects a deleted account', async () => {
    await expect(hasActiveSocketUser('user-123', 0, async () => null)).resolves.toBe(false)
  })

  it('rejects a session invalidated by a role change', async () => {
    await expect(hasActiveSocketUser('user-123', 1, async () => ({ sessionVersion: 2 }))).resolves.toBe(false)
  })

  it('rejects an existing socket after account erasure increments the session version', async () => {
    await expect(hasActiveSocketUser('user-123', 4, async () => ({ sessionVersion: 5 }))).resolves.toBe(false)
  })

  it('rejects a user marked for account erasure even if a version is accidentally unchanged', async () => {
    await expect(hasActiveSocketUser('user-123', 2, async () => ({ sessionVersion: 2, deletionPendingAt: new Date() }))).resolves.toBe(false)
  })

  it('supports legacy sessions as version zero', async () => {
    await expect(hasActiveSocketUser('user-123', 0, async () => ({}))).resolves.toBe(true)
  })
})
