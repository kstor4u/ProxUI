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
      freshness: 'unknown',
      limit: 25,
      offset: 0,
    })).toEqual({ ownerId: 'owner-1', source: 'his', freshness: 'unknown' })
  })

  it('isolates identical event identifiers under different owners', () => {
    const filters = { state: 'active' as const }
    const firstOwner = buildHisAttentionEventQuery('owner-1', filters)
    const secondOwner = buildHisAttentionEventQuery('owner-2', filters)
    expect(firstOwner).toEqual({ ownerId: 'owner-1', state: 'active' })
    expect(secondOwner).toEqual({ ownerId: 'owner-2', state: 'active' })
    expect(firstOwner).not.toEqual(secondOwner)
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

  it('rejects a stale decision snapshot after the event has been observed again', () => {
    const viewedAt = new Date('2026-12-22T10:05:00.000Z')
    const observedAgainAt = new Date('2026-12-22T10:06:00.000Z')
    const staleFilter = buildHisAttentionDecisionFilter('owner-1', 'event-1', viewedAt, 'acknowledged')
    const currentFilter = buildHisAttentionDecisionFilter('owner-1', 'event-1', observedAgainAt, 'acknowledged')
    expect(staleFilter.lastObservedAt).toEqual(viewedAt)
    expect(staleFilter.lastObservedAt).not.toEqual(observedAgainAt)
    expect(currentFilter.lastObservedAt).toEqual(observedAgainAt)
  })
})
