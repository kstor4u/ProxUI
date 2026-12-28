import { isValidObjectId } from 'mongoose'
import { HisAttentionEvent } from '../../models/HisAttentionEvent.js'

export type HisAttentionListFilters = {
  state?: 'active' | 'acknowledged' | 'resolved' | 'unknown'
  severity?: 'critical' | 'high' | 'medium' | 'low' | 'info'
  source?: 'proxmox' | 'his' | 'backup' | 'certificate' | 'network' | 'system'
  freshness?: 'fresh' | 'stale' | 'unknown'
  limit: number
  offset: number
}

export type HisAttentionDecisionErrorCode = 'not_found' | 'conflict' | 'invalid'

export class HisAttentionDecisionError extends Error {
  constructor(public readonly code: HisAttentionDecisionErrorCode, message: string) {
    super(message)
    this.name = 'HisAttentionDecisionError'
  }
}

/** An observation older than this is never presented as current. */
export const HIS_ATTENTION_FRESH_MS = 15 * 60 * 1000

export function presentHisAttentionFreshness(
  event: { freshness: string; lastObservedAt: Date },
  now = new Date(),
) {
  if (event.freshness !== 'fresh') return event.freshness
  return now.getTime() - new Date(event.lastObservedAt).getTime() > HIS_ATTENTION_FRESH_MS ? 'stale' : 'fresh'
}

export function buildHisAttentionEventQuery(ownerId: string, filters: Partial<HisAttentionListFilters>, now = new Date()) {
  const query: Record<string, unknown> = { ownerId }
  if (filters.state) query.state = filters.state
  if (filters.severity) query.severity = filters.severity
  if (filters.source) query.source = filters.source
  const cutoff = new Date(now.getTime() - HIS_ATTENTION_FRESH_MS)
  if (filters.freshness === 'fresh') Object.assign(query, { freshness: 'fresh', lastObservedAt: { $gte: cutoff } })
  else if (filters.freshness === 'stale') query.$or = [{ freshness: 'stale' }, { freshness: 'fresh', lastObservedAt: { $lt: cutoff } }]
  else if (filters.freshness) query.freshness = filters.freshness
  return query
}

export async function listHisAttentionEvents(ownerId: string, filters: HisAttentionListFilters) {
  const now = new Date()
  const query = buildHisAttentionEventQuery(ownerId, filters, now)
  const [events, total] = await Promise.all([
    HisAttentionEvent.find(query).sort({ severityRank: -1, lastObservedAt: -1, _id: 1 })
      .skip(filters.offset).limit(filters.limit).lean().exec(),
    HisAttentionEvent.countDocuments(query).exec(),
  ])
  const presented = events.map((event: any) => ({ ...event, freshness: presentHisAttentionFreshness(event, now) }))
  return { events: presented, total, limit: filters.limit, offset: filters.offset }
}

export function buildHisAttentionDecisionFilter(
  ownerId: string,
  eventId: string,
  expectedLastObservedAt: Date,
  nextState: 'acknowledged' | 'active',
) {
  const allowedStates = nextState === 'acknowledged' ? ['active', 'unknown'] : ['acknowledged', 'resolved']
  return { ownerId, _id: eventId, lastObservedAt: expectedLastObservedAt, state: { $in: allowedStates } }
}

async function decideHisAttentionEvent(
  ownerId: string,
  eventId: string,
  expectedLastObservedAt: Date,
  nextState: 'acknowledged' | 'active',
) {
  if (!isValidObjectId(eventId) || !ownerId || !Number.isFinite(expectedLastObservedAt.getTime())) {
    throw new HisAttentionDecisionError('invalid', 'Décision d’attention invalide.')
  }
  const event = await HisAttentionEvent.findOneAndUpdate(
    buildHisAttentionDecisionFilter(ownerId, eventId, expectedLastObservedAt, nextState),
    { $set: { state: nextState } },
    { new: true, runValidators: true },
  ).lean().exec()
  if (event) return event

  const existing = await HisAttentionEvent.exists({ ownerId, _id: eventId })
  if (!existing) throw new HisAttentionDecisionError('not_found', 'Événement d’attention introuvable.')
  throw new HisAttentionDecisionError('conflict', 'L’événement a changé depuis sa consultation ; rechargez les preuves.')
}

export function acknowledgeHisAttentionEvent(ownerId: string, eventId: string, expectedLastObservedAt: Date) {
  return decideHisAttentionEvent(ownerId, eventId, expectedLastObservedAt, 'acknowledged')
}

export function reopenHisAttentionEvent(ownerId: string, eventId: string, expectedLastObservedAt: Date) {
  return decideHisAttentionEvent(ownerId, eventId, expectedLastObservedAt, 'active')
}
