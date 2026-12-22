export type HisAttentionSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info'
export type HisAttentionFreshness = 'fresh' | 'stale' | 'unknown'
export type HisAttentionCoverage = 'complete' | 'partial' | 'unavailable'
export type HisAttentionState = 'active' | 'acknowledged' | 'resolved' | 'unknown'

export type HisAttentionTarget = {
  serverId: string
  targetType: 'server' | 'node' | 'vm' | 'ct' | 'service' | 'route'
  targetId: string
}

export type HisAttentionEvent = {
  schemaVersion: 1
  id: string
  fingerprint: string
  source: 'proxmox' | 'his' | 'backup' | 'certificate' | 'network' | 'system'
  category: string
  code: string
  severity: HisAttentionSeverity
  target: HisAttentionTarget
  firstObservedAt: string
  lastObservedAt: string
  freshness: HisAttentionFreshness
  coverage: HisAttentionCoverage
  state: HisAttentionState
  summary: string
  sourceRef: { kind: string; id: string }
}

const severityRank: Record<HisAttentionSeverity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
}

function timestamp(value: string): number | null {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function targetKey(target: HisAttentionTarget): string {
  return [target.serverId, target.targetType, target.targetId].join(':')
}

function identityKey(event: HisAttentionEvent): string {
  return [event.fingerprint, event.source, event.category, event.code, targetKey(event.target)].join('|')
}

function earliest(values: string[]): string {
  return values.reduce((best, value) => {
    const nextTime = timestamp(value)
    const bestTime = timestamp(best)
    if (nextTime === null) return best
    if (bestTime === null || nextTime < bestTime) return value
    return best
  })
}

function latest(values: string[]): string {
  return values.reduce((best, value) => {
    const nextTime = timestamp(value)
    const bestTime = timestamp(best)
    if (nextTime === null) return best
    if (bestTime === null || nextTime > bestTime) return value
    return best
  })
}

/** Merge repeated observations without turning incomplete evidence into a healthy state. */
export function aggregateHisAttentionEvents(events: HisAttentionEvent[]): HisAttentionEvent[] {
  const groups = new Map<string, HisAttentionEvent[]>()
  for (const event of events) {
    const key = identityKey(event)
    const group = groups.get(key) ?? []
    group.push(event)
    groups.set(key, group)
  }

  return [...groups.values()].map((group) => {
    const first = group[0]!
    const observed = group.flatMap((event) => [event.firstObservedAt, event.lastObservedAt])
    const severity = group.reduce((best, event) =>
      severityRank[event.severity] > severityRank[best] ? event.severity : best, first.severity)
    const freshness: HisAttentionFreshness = group.some((event) => event.freshness === 'stale')
      ? 'stale'
      : group.every((event) => event.freshness === 'fresh') ? 'fresh' : 'unknown'
    const coverage: HisAttentionCoverage = group.some((event) => event.coverage === 'unavailable')
      ? 'unavailable'
      : group.every((event) => event.coverage === 'complete') ? 'complete' : 'partial'
    const state: HisAttentionState = group.some((event) => event.state === 'active')
      ? 'active'
      : group.some((event) => event.state === 'unknown') ? 'unknown'
        : group.every((event) => event.state === 'resolved') ? 'resolved' : 'acknowledged'
    const newest = [...group].sort((a, b) =>
      (timestamp(b.lastObservedAt) ?? -Infinity) - (timestamp(a.lastObservedAt) ?? -Infinity))[0]!

    return {
      ...first,
      id: group.map((event) => event.id).sort()[0]!,
      severity,
      firstObservedAt: earliest(observed),
      lastObservedAt: latest(observed),
      freshness,
      coverage,
      state,
      summary: newest.summary,
      sourceRef: newest.sourceRef,
    }
  }).sort((a, b) =>
    severityRank[b.severity] - severityRank[a.severity]
    || (timestamp(b.lastObservedAt) ?? -Infinity) - (timestamp(a.lastObservedAt) ?? -Infinity)
    || a.fingerprint.localeCompare(b.fingerprint))
}
