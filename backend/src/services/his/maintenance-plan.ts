import { createHash } from 'node:crypto'
import { compareHisVersions, type HisVersionEvidence, type HisVersionSourceStatus } from './version-policy.js'
import type { HisService } from './catalog.js'
import type { HisRuntimeRegistryEntry } from './runtime.js'

/** A maintenance plan is a reviewable document. Nothing in ProxUI can execute it. */
export class HisMaintenancePlanError extends Error {
  constructor(public readonly code: 'not_found' | 'not_applicable' | 'conflict' | 'invalid', message: string) {
    super(message)
    this.name = 'HisMaintenancePlanError'
  }
}

export type HisMaintenancePlanInput = {
  service: HisService
  entry: HisRuntimeRegistryEntry
  node: string | undefined
  available: (HisVersionEvidence & { sourceKind: string; sourceId: string; status: HisVersionSourceStatus }) | undefined
  backupPolicy: { enabled: boolean; maxAgeDays: number; minimumArchives: number } | undefined
}

/** Deterministic for identical evidence: no clock value or observation timestamp enters the content. */
export function buildHisMaintenancePlan(input: HisMaintenancePlanInput, now = new Date()) {
  const { service, entry, node, available, backupPolicy } = input
  if (entry.serviceId !== service.id) throw new HisMaintenancePlanError('invalid', 'Le service ne correspond pas à l’instance.')
  if (!node) throw new HisMaintenancePlanError('not_applicable', 'La cible exacte n’est pas visible dans l’inventaire Proxmox.')
  const version = entry.observations.version
  const installed: HisVersionEvidence | undefined = version
    ? { value: version.value, source: version.source ?? 'service-probe', observedAt: version.observedAt, maxAgeSeconds: version.maxAgeSeconds }
    : undefined
  const comparison = compareHisVersions(installed, available, now.getTime(), available?.status ?? 'ok')
  if (comparison !== 'update_available' || !installed || !available) {
    throw new HisMaintenancePlanError('not_applicable', `Aucun plan possible : comparaison « ${comparison} ».`)
  }
  const backupReady = Boolean(backupPolicy?.enabled)
  const content = {
    schemaVersion: 1 as const,
    executionAvailable: false as const,
    target: {
      serviceId: service.id, instanceId: entry.instanceId, serverId: entry.guest.serverId,
      node, guestType: entry.guest.type, guestId: entry.guest.id,
    },
    versions: {
      installed: { value: installed.value, source: installed.source, maxAgeSeconds: installed.maxAgeSeconds },
      available: { value: available.value, sourceKind: available.sourceKind, sourceId: available.sourceId, maxAgeSeconds: available.maxAgeSeconds },
    },
    preconditions: [
      { id: 'target-in-inventory', met: true },
      { id: 'versions-fresh', met: true },
      { id: 'backup-policy-enabled', met: backupReady },
    ],
    dependencies: [...service.prerequisites].sort(),
    risks: { level: service.risk, notes: [...service.reviewNotes] },
    backup: {
      required: true,
      scope: [...service.backupScope],
      policy: backupReady ? { maxAgeDays: backupPolicy!.maxAgeDays, minimumArchives: backupPolicy!.minimumArchives } : null,
    },
    rollback: [
      'Vérifier une sauvegarde de l’invité antérieure à l’intervention avant de commencer.',
      'En cas d’échec, restaurer vers un nouvel identifiant sans écraser l’invité d’origine.',
      ...service.restoreNotes,
    ],
  }
  return { content, digest: createHash('sha256').update(JSON.stringify(content), 'utf8').digest('hex') }
}
