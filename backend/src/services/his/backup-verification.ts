import { createHash } from 'node:crypto'

export type HisBackupArchiveIdentity = {
  serverId: string
  node: string
  storage: string
  volid: string
  format?: string
  size?: number
  ctime?: number
  vmid?: number
}

export type HisBackupVerificationMethod = 'metadata-check' | 'proxmox-verify' | 'application-check' | 'restore-test'
export type HisBackupVerificationStatus = 'verified' | 'failed' | 'unknown'
export type HisBackupEvidenceLevel = 'metadata-valid' | 'integrity-verified' | 'application-consistent' | 'restore-tested' | 'unknown' | 'failed'

const evidenceLevelByMethod: Record<HisBackupVerificationMethod, HisBackupEvidenceLevel> = {
  'metadata-check': 'metadata-valid',
  'proxmox-verify': 'integrity-verified',
  'application-check': 'application-consistent',
  'restore-test': 'restore-tested',
}

/** Hash only the exact, non-secret identity and metadata of one visible archive. */
export function buildHisBackupSnapshotDigest(archive: HisBackupArchiveIdentity): string {
  const snapshot = [
    archive.serverId,
    archive.node,
    archive.storage,
    archive.volid,
    archive.format ?? null,
    archive.size ?? null,
    archive.ctime ?? null,
    archive.vmid ?? null,
  ]
  return createHash('sha256').update(JSON.stringify(snapshot), 'utf8').digest('hex')
}

/** A verification result proves only the level actually performed by its declared method. */
export function classifyHisBackupVerification(
  method: HisBackupVerificationMethod,
  status: HisBackupVerificationStatus,
): HisBackupEvidenceLevel {
  if (status === 'failed') return 'failed'
  if (status === 'unknown') return 'unknown'
  return evidenceLevelByMethod[method]
}
