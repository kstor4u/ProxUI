import { z } from 'zod'

/**
 * Runtime observations are deliberately independent: a running Proxmox guest
 * is not evidence that an application inside it is healthy or installed.
 */
export const hisRuntimeRegistryEntrySchema = z.object({
  schemaVersion: z.literal(1),
  serviceId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  instanceId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
  relation: z.enum(['standalone', 'embedded']),
  parentInstanceId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/).optional(),
  guest: z.object({
    serverId: z.string().min(1).max(128),
    type: z.enum(['ct', 'vm']),
    id: z.number().int().min(100).max(999999),
  }).strict(),
  source: z.enum(['his-installer', 'his-agent', 'operator-declared']),
  discoveredAt: z.string().datetime({ offset: true }),
  lastSeenAt: z.string().datetime({ offset: true }),
  observations: z.object({
    guest: z.object({
      state: z.enum(['running', 'stopped', 'unknown']),
      observedAt: z.string().datetime({ offset: true }),
      maxAgeSeconds: z.number().int().min(1).max(86400),
    }).strict().optional(),
    service: z.object({
      state: z.enum(['healthy', 'degraded', 'stopped', 'unknown', 'not-installed']),
      observedAt: z.string().datetime({ offset: true }),
      maxAgeSeconds: z.number().int().min(1).max(86400),
    }).strict().optional(),
    version: z.object({
      value: z.string().min(1).max(128),
      source: z.enum(['his-installer', 'package-manager', 'container-image', 'service-probe', 'operator-declared']).optional(),
      observedAt: z.string().datetime({ offset: true }),
      maxAgeSeconds: z.number().int().min(1).max(604800),
    }).strict().optional(),
  }).strict(),
}).strict().superRefine((entry, context) => {
  if (entry.relation === 'embedded' && !entry.parentInstanceId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['parentInstanceId'], message: 'Un composant intégré doit référencer son instance parente.' })
  }
  if (entry.relation === 'standalone' && entry.parentInstanceId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['parentInstanceId'], message: 'Une instance autonome ne peut pas déclarer de parent.' })
  }
})

export type HisRuntimeRegistryEntry = z.infer<typeof hisRuntimeRegistryEntrySchema>
export type HisRuntimeDimensionState = 'fresh' | 'stale' | 'unknown'

export interface HisRuntimeState {
  serviceId: string
  instanceId: string
  relation: 'standalone' | 'embedded'
  parentInstanceId?: string
  guest: { state: 'running' | 'stopped' | 'unknown'; freshness: HisRuntimeDimensionState }
  service: { state: 'healthy' | 'degraded' | 'stopped' | 'unknown' | 'not-installed'; freshness: HisRuntimeDimensionState }
  version: { value?: string; source?: 'his-installer' | 'package-manager' | 'container-image' | 'service-probe' | 'operator-declared'; freshness: HisRuntimeDimensionState }
}

function freshness(
  observation: { observedAt: string; maxAgeSeconds: number } | undefined,
  now: number,
): HisRuntimeDimensionState {
  if (!observation) return 'unknown'
  const observedAt = Date.parse(observation.observedAt)
  if (!Number.isFinite(observedAt) || observedAt > now) return 'unknown'
  return now - observedAt <= observation.maxAgeSeconds * 1000 ? 'fresh' : 'stale'
}

/** Resolve freshness independently for guest, service and version evidence. */
export function resolveHisRuntimeState(
  entry: HisRuntimeRegistryEntry,
  now = Date.now(),
): HisRuntimeState {
  const guestFreshness = freshness(entry.observations.guest, now)
  const serviceFreshness = freshness(entry.observations.service, now)
  const versionFreshness = freshness(entry.observations.version, now)
  return {
    serviceId: entry.serviceId,
    instanceId: entry.instanceId,
    relation: entry.relation,
    ...(entry.parentInstanceId ? { parentInstanceId: entry.parentInstanceId } : {}),
    guest: {
      state: guestFreshness === 'fresh' ? entry.observations.guest!.state : 'unknown',
      freshness: guestFreshness,
    },
    service: {
      state: serviceFreshness === 'fresh' ? entry.observations.service!.state : 'unknown',
      freshness: serviceFreshness,
    },
    version: {
      ...(versionFreshness === 'fresh' && entry.observations.version ? { value: entry.observations.version.value } : {}),
      ...(versionFreshness === 'fresh' && entry.observations.version?.source ? { source: entry.observations.version.source } : {}),
      freshness: versionFreshness,
    },
  }
}

/** Return duplicate identities rather than silently choosing a runtime record. */
export function findDuplicateHisRuntimeInstances(entries: HisRuntimeRegistryEntry[]): string[] {
  const counts = new Map<string, number>()
  for (const entry of entries) {
    const identity = entry.instanceId
    counts.set(identity, (counts.get(identity) ?? 0) + 1)
  }
  return [...counts.entries()].filter(([, count]) => count > 1).map(([identity]) => identity).sort()
}
