import type { HisBackupArchiveIdentity, HisBackupVerificationStatus } from './backup-verification.js'
import type { HisAttentionSignal } from './attention-feed.js'

/**
 * The only integrity primitive used is the documented `verification` field of the storage content
 * listing, filled by Proxmox Backup Server. ProxUI never starts a verification itself.
 */
export type HisBackupProbeListing = {
  volid?: string
  format?: string
  size?: number
  ctime?: number
  vmid?: number
  verification?: { state?: unknown; upid?: unknown }
}

export type HisBackupProbeResult = {
  status: HisBackupVerificationStatus
  /** Date of the recorded verification when known, otherwise date of this reading. */
  observedAt: string
  sourceTaskId?: string
  retentionDays: number
  checks: string[]
}

const UNKNOWN_RETENTION_DAYS = 30

/** PBS UPID: UPID:node:pid:pstart:task_id:starttime:type:id:auth: (hexadecimal fields). */
export function parsePbsVerificationUpid(upid: unknown, now: Date): Date | null {
  if (typeof upid !== 'string' || upid.length > 512 || /[\u0000-\u001f]/.test(upid)) return null
  const parts = upid.split(':')
  if (parts[0] !== 'UPID' || !/^[0-9A-Fa-f]{8}$/.test(parts[5] ?? '') || !/^verif/.test(parts[6] ?? '')) return null
  const startedAt = new Date(Number.parseInt(parts[5]!, 16) * 1000)
  return startedAt.getTime() > 0 && startedAt.getTime() <= now.getTime() ? startedAt : null
}

/** Refuse duplicated listings: an ambiguous archive identity can never carry a proof. */
export function findExactBackupListing(listing: unknown, volid: string): HisBackupProbeListing | 'absent' | 'ambiguous' {
  if (!Array.isArray(listing)) return 'absent'
  const matches = listing.filter((item): item is HisBackupProbeListing => Boolean(item) && typeof item === 'object' && item.volid === volid)
  if (matches.length === 0) return 'absent'
  return matches.length === 1 ? matches[0]! : 'ambiguous'
}

export function buildBackupProbeArchive(
  scope: { serverId: string; node: string; storage: string },
  listing: HisBackupProbeListing,
): HisBackupArchiveIdentity {
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
  const size = number(listing.size)
  const ctime = number(listing.ctime)
  const vmid = number(listing.vmid)
  return {
    ...scope,
    volid: String(listing.volid),
    ...(typeof listing.format === 'string' ? { format: listing.format.slice(0, 32) } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(ctime !== undefined ? { ctime } : {}),
    ...(vmid !== undefined ? { vmid } : {}),
  }
}

export function evaluateBackupProbe(listing: HisBackupProbeListing, now = new Date()): HisBackupProbeResult {
  const unknown = (reason: string): HisBackupProbeResult => ({
    status: 'unknown', observedAt: now.toISOString(), retentionDays: UNKNOWN_RETENTION_DAYS, checks: [reason],
  })
  // A partial archive cannot inherit a proof, whatever the storage reports.
  if (typeof listing.size !== 'number' || !(listing.size > 0) || typeof listing.ctime !== 'number') {
    return unknown('Métadonnées d’archive incomplètes.')
  }
  const state = listing.verification?.state
  if (state !== 'ok' && state !== 'failed') return unknown('Aucune vérification enregistrée par Proxmox Backup Server.')
  const verifiedAt = parsePbsVerificationUpid(listing.verification?.upid, now)
  if (!verifiedAt || verifiedAt.getTime() < listing.ctime * 1000) return unknown('Date de la vérification Proxmox Backup Server inexploitable.')
  const ageDays = Math.floor((now.getTime() - verifiedAt.getTime()) / (24 * 60 * 60 * 1000))
  // Receipts are bounded to 365 days of retention; an older verification is no longer evidence.
  if (ageDays > 335) return unknown('Vérification Proxmox Backup Server trop ancienne.')
  const upid = String(listing.verification!.upid)
  return {
    status: state === 'ok' ? 'verified' : 'failed',
    observedAt: verifiedAt.toISOString(),
    ...(upid.length <= 128 ? { sourceTaskId: upid } : {}),
    retentionDays: ageDays + 30,
    checks: [`Vérification Proxmox Backup Server enregistrée : ${state}.`],
  }
}

export function buildBackupProbeSignals(archive: HisBackupArchiveIdentity, result: HisBackupProbeResult): HisAttentionSignal[] {
  if (result.status === 'unknown') return []
  const identity = {
    source: 'backup' as const,
    category: 'integrity',
    code: 'backup-integrity-failed',
    target: { serverId: archive.serverId, targetType: 'service' as const, targetId: `${archive.storage}/${archive.volid}`.slice(-160) },
  }
  if (result.status === 'verified') return [{ kind: 'clear', identity, observedAt: result.observedAt }]
  return [{
    kind: 'raise',
    event: {
      ...identity,
      severity: 'critical',
      firstObservedAt: result.observedAt,
      lastObservedAt: result.observedAt,
      freshness: 'fresh',
      coverage: 'complete',
      state: 'active',
      summary: `Vérification en échec pour l’archive ${archive.volid}.`.slice(0, 240),
      sourceRef: { kind: 'backup-probe', id: archive.volid.slice(-160) },
    },
  }]
}
