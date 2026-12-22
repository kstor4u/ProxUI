import { createHash } from 'node:crypto'
import { HisAttentionEvent } from '../models/HisAttentionEvent.js'

export type HisAttentionObservationInput = {
  source: 'proxmox' | 'his' | 'backup' | 'certificate' | 'network' | 'system'
  category: string
  code: string
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info'
  target: { serverId: string; targetType: 'server' | 'node' | 'vm' | 'ct' | 'service' | 'route'; targetId: string }
  firstObservedAt: string
  lastObservedAt: string
  freshness: 'fresh' | 'stale' | 'unknown'
  coverage: 'complete' | 'partial' | 'unavailable'
  state: 'active' | 'acknowledged' | 'resolved' | 'unknown'
  summary: string
  sourceRef: { kind: string; id: string }
}

export function buildHisAttentionFingerprint(input: Pick<HisAttentionObservationInput, 'source' | 'category' | 'code' | 'target'>): string {
  const identity = JSON.stringify([
    input.source,
    input.category,
    input.code,
    input.target.serverId,
    input.target.targetType,
    input.target.targetId,
  ])
  return createHash('sha256').update(identity, 'utf8').digest('hex')
}

export function buildHisAttentionUpsert(
  ownerId: string,
  input: HisAttentionObservationInput,
  now = new Date(),
  retentionDays = 30,
) {
  if (!ownerId || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
    throw new Error('Invalid attention event persistence scope or retention')
  }
  const firstObservedAt = new Date(input.firstObservedAt)
  const lastObservedAt = new Date(input.lastObservedAt)
  if (!Number.isFinite(firstObservedAt.getTime()) || !Number.isFinite(lastObservedAt.getTime())
    || firstObservedAt.getTime() > lastObservedAt.getTime() || lastObservedAt.getTime() > now.getTime()) {
    throw new Error('Invalid attention event observation window')
  }

  const fingerprint = buildHisAttentionFingerprint(input)
  const expiresAt = new Date(lastObservedAt.getTime() + retentionDays * 24 * 60 * 60 * 1000)
  return {
    filter: { ownerId, fingerprint },
    update: {
      $set: {
        severity: input.severity,
        severityRank: ({ critical: 5, high: 4, medium: 3, low: 2, info: 1 } as const)[input.severity],
        lastObservedAt,
        freshness: input.freshness,
        coverage: input.coverage,
        state: input.state,
        summary: input.summary,
        expiresAt,
      },
      $setOnInsert: {
        ownerId,
        schemaVersion: 1,
        fingerprint,
        source: input.source,
        category: input.category,
        code: input.code,
        target: input.target,
        firstObservedAt,
        sourceRef: input.sourceRef,
      },
    },
    options: { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
  }
}

/** Idempotently refresh one owner-scoped event; its original identity and provenance remain immutable. */
export async function upsertHisAttentionEvent(
  ownerId: string,
  input: HisAttentionObservationInput,
  now = new Date(),
  retentionDays = 30,
) {
  const operation = buildHisAttentionUpsert(ownerId, input, now, retentionDays)
  return HisAttentionEvent.findOneAndUpdate(operation.filter, operation.update, operation.options)
}
