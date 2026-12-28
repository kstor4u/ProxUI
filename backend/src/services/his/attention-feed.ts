import { HisAttentionEvent } from '../../models/HisAttentionEvent.js'
import {
  buildHisAttentionFingerprint,
  buildHisAttentionUpsert,
  type HisAttentionObservationInput,
} from '../hisAttentionEvents.js'
import type { HisProxmoxServerInventory } from './inventory.js'

type Identity = Pick<HisAttentionObservationInput, 'source' | 'category' | 'code' | 'target'>

/** One signal either raises an event, or positively proves that it cleared. Unknown evidence produces neither. */
export type HisAttentionSignal =
  | { kind: 'raise'; event: HisAttentionObservationInput }
  | { kind: 'clear'; identity: Identity; observedAt: string }

const RANK = { critical: 5, high: 4, medium: 3, low: 2, info: 1 } as const
const DAY_MS = 24 * 60 * 60 * 1000

function signal(
  raised: boolean,
  identity: Identity,
  observedAt: string,
  details: Pick<HisAttentionObservationInput, 'severity' | 'coverage' | 'summary' | 'sourceRef'>,
): HisAttentionSignal {
  if (!raised) return { kind: 'clear', identity, observedAt }
  return {
    kind: 'raise',
    event: {
      ...identity, ...details,
      summary: details.summary.slice(0, 240),
      firstObservedAt: observedAt,
      lastObservedAt: observedAt,
      freshness: 'fresh',
      state: 'active',
    },
  }
}

/** Server reachability evidence from one owner-scoped Proxmox inventory read. */
export function buildServerInventorySignals(servers: HisProxmoxServerInventory[]): HisAttentionSignal[] {
  return servers.flatMap((server) => {
    if (!server.observedAt) return []
    const target = { serverId: server.id, targetType: 'server' as const, targetId: server.id }
    const sourceRef = { kind: 'proxmox-inventory', id: server.id }
    const unreachable = signal(server.status === 'offline',
      { source: 'proxmox', category: 'availability', code: 'server-unreachable', target }, server.observedAt,
      { severity: 'high', coverage: 'unavailable', summary: `Serveur ${server.name} injoignable.`, sourceRef })
    // An unreachable server says nothing about the completeness of its inventory.
    if (server.status === 'offline') return [unreachable]
    return [unreachable, signal(server.status === 'partial',
      { source: 'proxmox', category: 'availability', code: 'inventory-partial', target }, server.observedAt,
      { severity: 'medium', coverage: 'partial', summary: `Inventaire partiel du serveur ${server.name}.`, sourceRef })]
  })
}

export type HisStatusObservationSignalInput = {
  jobId: string
  serviceId: string
  guestId: number
  state: string
  observedAt: Date | string
  routeInventoryStatus?: string | null
  uncoveredRouteCount?: number | null
  unknownRouteCount?: number | null
  unresolvedDnsRouteCount?: number | null
  unknownDnsRouteCount?: number | null
  expiredCertificateCount?: number | null
}

const SERVICE_SEVERITY: Record<string, HisAttentionObservationInput['severity']> = {
  failed: 'critical', degraded: 'high', stopped: 'medium', not_found: 'medium',
}

export function buildStatusObservationSignals(observation: HisStatusObservationSignalInput): HisAttentionSignal[] {
  const observedAt = new Date(observation.observedAt).toISOString()
  const target = { serverId: 'his-agent', targetType: 'service' as const, targetId: `${observation.serviceId}:${observation.guestId}` }
  const sourceRef = { kind: 'his-status-observation', id: observation.jobId }
  const complete = observation.routeInventoryStatus === 'complete'
  const signals: HisAttentionSignal[] = []

  const severity = SERVICE_SEVERITY[observation.state]
  if (severity || observation.state === 'running') {
    signals.push(signal(Boolean(severity),
      { source: 'his', category: 'service', code: 'service-not-running', target }, observedAt,
      { severity: severity ?? 'info', coverage: 'complete', summary: `Service ${observation.serviceId} : état ${observation.state}.`, sourceRef }))
  }

  const counted = (
    count: number | null | undefined,
    provesClear: boolean,
    identity: Omit<Identity, 'target'>,
    level: HisAttentionObservationInput['severity'],
    label: string,
  ) => {
    if (count === undefined || count === null || (count === 0 && !provesClear)) return
    signals.push(signal(count > 0, { ...identity, target }, observedAt,
      { severity: level, coverage: complete ? 'complete' : 'partial', summary: `${label} : ${count}.`, sourceRef }))
  }
  counted(observation.expiredCertificateCount, complete,
    { source: 'certificate', category: 'certificate', code: 'certificate-expired' }, 'high', 'Certificats expirés')
  counted(observation.uncoveredRouteCount, complete && observation.unknownRouteCount === 0,
    { source: 'certificate', category: 'route', code: 'route-uncovered' }, 'medium', 'Routes sans certificat')
  counted(observation.unresolvedDnsRouteCount, complete && observation.unknownDnsRouteCount === 0,
    { source: 'network', category: 'route', code: 'route-dns-unresolved' }, 'medium', 'Routes sans résolution DNS')
  return signals
}

export type ProxmoxTaskSignalInput = {
  taskId: string
  serverId: string
  guestType: 'qemu' | 'lxc'
  vmid: number
  action: string
  status: string
  exitStatus?: string | null
  observedAt: string
}

export function buildProxmoxTaskSignals(task: ProxmoxTaskSignalInput): HisAttentionSignal[] {
  if (task.status !== 'stopped' || !task.exitStatus) return []
  const failed = task.exitStatus !== 'OK' && !task.exitStatus.startsWith('WARNINGS')
  return [signal(failed, {
    source: task.action.startsWith('backup') ? 'backup' : 'proxmox',
    category: 'task',
    code: `task-failed:${task.action}`.slice(0, 96),
    target: { serverId: task.serverId, targetType: task.guestType === 'qemu' ? 'vm' : 'ct', targetId: String(task.vmid) },
  }, task.observedAt, {
    severity: 'high', coverage: 'complete',
    summary: `Échec de la tâche ${task.action} sur la machine ${task.vmid}.`,
    sourceRef: { kind: 'proxmox-task', id: task.taskId.slice(0, 160) },
  })]
}

async function raise(ownerId: string, event: HisAttentionObservationInput, now: Date) {
  const operation = buildHisAttentionUpsert(ownerId, event, now)
  const { state, ...refreshed } = operation.update.$set
  // An acknowledgement survives a repeated observation, but not a worsening of the signal.
  await HisAttentionEvent.updateOne(
    { ...operation.filter, state: 'acknowledged', severityRank: { $lt: RANK[event.severity] } },
    { $set: { state: 'active' } },
  )
  const write = () => HisAttentionEvent.updateOne(
    { ...operation.filter, lastObservedAt: { $lte: refreshed.lastObservedAt } },
    { $set: refreshed, $setOnInsert: { ...operation.update.$setOnInsert, state } },
    { upsert: true, runValidators: true },
  )
  try {
    await write()
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
    // Either a concurrent insert, or a newer observation already stored: retry once, then keep the newer one.
    try { await write() } catch (retry) {
      if ((retry as { code?: number }).code !== 11000) throw retry
      return
    }
  }
  await HisAttentionEvent.updateOne(
    { ...operation.filter, lastObservedAt: refreshed.lastObservedAt, state: { $in: ['resolved', 'unknown'] } },
    { $set: { state: 'active' } },
  )
}

async function clear(ownerId: string, identity: Identity, observedAt: Date) {
  await HisAttentionEvent.updateOne(
    { ownerId, fingerprint: buildHisAttentionFingerprint(identity), lastObservedAt: { $lt: observedAt }, state: { $ne: 'resolved' } },
    { $set: { state: 'resolved', lastObservedAt: observedAt, freshness: 'fresh', coverage: 'complete', expiresAt: new Date(observedAt.getTime() + 30 * DAY_MS) } },
  )
}

export async function applyHisAttentionSignals(ownerId: string, signals: HisAttentionSignal[], now = new Date()) {
  for (const item of signals) {
    if (item.kind === 'raise') await raise(ownerId, item.event, now)
    else await clear(ownerId, item.identity, new Date(item.observedAt))
  }
}

/** Attention feeding is a side effect of a read: it must never delay or fail the request that observed the signal. */
export function feedHisAttention(ownerId: string | undefined, signals: HisAttentionSignal[]): void {
  if (!ownerId || signals.length === 0) return
  void applyHisAttentionSignals(ownerId, signals).catch(() => console.error('Unable to update the attention center.'))
}
