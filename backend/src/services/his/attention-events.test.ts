import { describe, expect, it } from 'vitest'
import { buildHisAttentionDecisionFilter, buildHisAttentionEventQuery } from './attention-events.js'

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
  it('uses compare-and-set filters for acknowledgements and reopen decisions', () => {
    const expected = new Date('2026-12-22T10:05:00.000Z')
    expect(buildHisAttentionDecisionFilter('owner-1', 'event-1', expected, 'acknowledged')).toEqual({
      ownerId: 'owner-1', _id: 'event-1', lastObservedAt: expected, state: { $in: ['active', 'unknown'] },
    })
    expect(buildHisAttentionDecisionFilter('owner-1', 'event-1', expected, 'active')).toEqual({
      ownerId: 'owner-1', _id: 'event-1', lastObservedAt: expected, state: { $in: ['acknowledged', 'resolved'] },
    })
  })

})
