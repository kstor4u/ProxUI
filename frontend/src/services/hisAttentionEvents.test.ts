import { describe, expect, it } from 'vitest'
import { aggregateHisAttentionEvents, type HisAttentionEvent } from './hisAttentionEvents'

const event = (overrides: Partial<HisAttentionEvent> = {}): HisAttentionEvent => ({
  schemaVersion: 1,
  id: 'event-1',
  fingerprint: 'disk:server-1:local:capacity',
  source: 'proxmox',
  category: 'storage',
  code: 'storage-capacity-high',
  severity: 'medium',
  target: { serverId: 'server-1', targetType: 'server', targetId: 'server-1' },
  firstObservedAt: '2026-12-22T10:00:00.000Z',
  lastObservedAt: '2026-12-22T10:00:00.000Z',
  freshness: 'fresh',
  coverage: 'complete',
  state: 'active',
  summary: 'Storage capacity is high',
  sourceRef: { kind: 'storage-observation', id: 'observation-1' },
  ...overrides,
})

describe('HIS operator attention aggregation', () => {
  it('deduplicates repeated observations and preserves the observation window', () => {
    const result = aggregateHisAttentionEvents([
      event(),
      event({
        id: 'event-2',
        severity: 'high',
        firstObservedAt: '2026-12-22T10:02:00.000Z',
        lastObservedAt: '2026-12-22T10:05:00.000Z',
        summary: 'Storage capacity is now critical',
        sourceRef: { kind: 'storage-observation', id: 'observation-2' },
      }),
    ])
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      severity: 'high',
      firstObservedAt: '2026-12-22T10:00:00.000Z',
      lastObservedAt: '2026-12-22T10:05:00.000Z',
      summary: 'Storage capacity is now critical',
      sourceRef: { id: 'observation-2' },
    })
  })

  it('does not merge events across different exact targets or source categories', () => {
    expect(aggregateHisAttentionEvents([
      event(),
      event({ id: 'event-2', target: { serverId: 'server-2', targetType: 'server', targetId: 'server-2' } }),
      event({ id: 'event-3', source: 'his' }),
      event({ id: 'event-4', category: 'network' }),
    ])).toHaveLength(4)
  })

  it('never promotes stale or incomplete evidence to fresh and complete', () => {
    const [result] = aggregateHisAttentionEvents([
      event(),
      event({ id: 'event-2', freshness: 'stale', coverage: 'partial' }),
    ])
    expect(result).toMatchObject({ freshness: 'stale', coverage: 'partial' })
  })

  it('keeps unknown state visible and active observations reopen an acknowledged event', () => {
    expect(aggregateHisAttentionEvents([
      event({ state: 'acknowledged' }),
      event({ id: 'event-2', state: 'unknown' }),
    ])[0]?.state).toBe('unknown')
    expect(aggregateHisAttentionEvents([
      event({ state: 'acknowledged' }),
      event({ id: 'event-2', state: 'active' }),
    ])[0]?.state).toBe('active')
  })

  it('sorts by severity, then newest observation, then stable fingerprint', () => {
    const result = aggregateHisAttentionEvents([
      event({ fingerprint: 'z', severity: 'low' }),
      event({ fingerprint: 'b', severity: 'high' }),
      event({ fingerprint: 'a', severity: 'high' }),
    ])
    expect(result.map((item) => item.fingerprint)).toEqual(['a', 'b', 'z'])
  })
})
