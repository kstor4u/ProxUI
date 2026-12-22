import { describe, expect, it } from 'vitest'
import { buildHisAttentionEventQuery } from './attention-events.js'

describe('HIS attention event query', () => {
  it('always scopes the query to the authenticated owner', () => {
    expect(buildHisAttentionEventQuery('owner-1', { state: 'active', severity: 'high' })).toEqual({
      ownerId: 'owner-1',
      state: 'active',
      severity: 'high',
    })
  })

  it('does not add unspecified filters or allow caller-provided owner overrides', () => {
    expect(buildHisAttentionEventQuery('owner-1', {
      source: 'his',
      freshness: 'stale',
      limit: 25,
      offset: 0,
    })).toEqual({ ownerId: 'owner-1', source: 'his', freshness: 'stale' })
  })
})
