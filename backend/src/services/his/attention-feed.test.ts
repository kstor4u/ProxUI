import { describe, expect, it } from 'vitest'
import { buildHisAttentionEventQuery, presentHisAttentionFreshness } from './attention-events.js'
import { buildProxmoxTaskSignals, buildServerInventorySignals, buildStatusObservationSignals } from './attention-feed.js'

const observedAt = '2026-12-27T10:00:00.000Z'
const observation = { jobId: 'job-1', serviceId: 'swag', guestId: 101, state: 'running', observedAt }
const kinds = (signals: ReturnType<typeof buildStatusObservationSignals>) =>
  signals.map((item) => `${item.kind}:${item.kind === 'raise' ? item.event.code : item.identity.code}`)

describe('attention signals', () => {
  it('never turns unknown evidence into a raised or cleared event', () => {
    expect(buildStatusObservationSignals({ ...observation, state: 'unknown' })).toEqual([])
  })

  it('does not clear a certificate problem from a partial inventory', () => {
    expect(kinds(buildStatusObservationSignals({ ...observation, routeInventoryStatus: 'partial', expiredCertificateCount: 0 })))
      .toEqual(['clear:service-not-running'])
    expect(kinds(buildStatusObservationSignals({ ...observation, routeInventoryStatus: 'partial', expiredCertificateCount: 2 })))
      .toEqual(['clear:service-not-running', 'raise:certificate-expired'])
  })

  it('clears route findings only when no route remains unknown', () => {
    const signals = buildStatusObservationSignals({
      ...observation, routeInventoryStatus: 'complete', uncoveredRouteCount: 0, unknownRouteCount: 1,
      unresolvedDnsRouteCount: 0, unknownDnsRouteCount: 0,
    })
    expect(kinds(signals)).toEqual(['clear:service-not-running', 'clear:route-dns-unresolved'])
  })

  it('says nothing about the inventory of an unreachable server', () => {
    const signals = buildServerInventorySignals([{ id: 's1', name: 'pve', status: 'offline', guests: [], observedAt }])
    expect(kinds(signals)).toEqual(['raise:server-unreachable'])
  })

  it('ignores running tasks and clears after a successful run', () => {
    const task = { taskId: 'UPID:x', serverId: 's1', guestType: 'lxc' as const, vmid: 101, action: 'backup-create', observedAt }
    expect(buildProxmoxTaskSignals({ ...task, status: 'running' })).toEqual([])
    expect(kinds(buildProxmoxTaskSignals({ ...task, status: 'stopped', exitStatus: 'job failed' }))).toEqual(['raise:task-failed:backup-create'])
    expect(kinds(buildProxmoxTaskSignals({ ...task, status: 'stopped', exitStatus: 'OK' }))).toEqual(['clear:task-failed:backup-create'])
  })

  it('presents an old observation as stale and filters it accordingly', () => {
    const now = new Date('2026-12-27T11:00:00.000Z')
    expect(presentHisAttentionFreshness({ freshness: 'fresh', lastObservedAt: new Date(observedAt) }, now)).toBe('stale')
    expect(presentHisAttentionFreshness({ freshness: 'unknown', lastObservedAt: new Date(observedAt) }, now)).toBe('unknown')
    expect(buildHisAttentionEventQuery('owner', { freshness: 'fresh' }, now)).toEqual({
      ownerId: 'owner', freshness: 'fresh', lastObservedAt: { $gte: new Date('2026-12-27T10:45:00.000Z') },
    })
  })
})
