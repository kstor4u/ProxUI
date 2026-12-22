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

export type HisBackupVerificationReceiptInput = {
  ownerId: string
  archive: HisBackupArchiveIdentity
  method: HisBackupVerificationMethod
  status: HisBackupVerificationStatus
  observedAt: string
  sourceTaskId?: string
  checks?: string[]
  retentionDays?: number
}

/** Build a bounded receipt; free-form command output is never accepted as a proof field. */
export function buildHisBackupVerificationReceipt(input: HisBackupVerificationReceiptInput, now = new Date()) {
  const observedAt = new Date(input.observedAt)
  const retentionDays = input.retentionDays ?? 30
  if (!input.ownerId || !Number.isFinite(observedAt.getTime()) || observedAt.getTime() > now.getTime()
    || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
    throw new Error('Invalid backup verification receipt scope or observation')
  }
  if (input.sourceTaskId && (input.sourceTaskId.length > 128 || /[\r\n\u0000-\u001f]/.test(input.sourceTaskId))) {
    throw new Error('Invalid backup verification task reference')
  }
  const checks = (input.checks ?? []).slice(0, 12).map((value) =>
    value.replace(/[\r\n\u0000-\u001f]/g, ' ').slice(0, 240),
  )
  const snapshotDigest = buildHisBackupSnapshotDigest(input.archive)
  const evidenceLevel = classifyHisBackupVerification(input.method, input.status)
  const evidenceDigest = createHash('sha256').update(JSON.stringify([
    snapshotDigest, input.method, input.status, evidenceLevel, observedAt.toISOString(),
    input.sourceTaskId ?? null, checks,
  ]), 'utf8').digest('hex')
  return {
    ownerId: input.ownerId,
    snapshotDigest,
    archive: input.archive,
    method: input.method,
    status: input.status,
    evidenceLevel,
    observedAt,
    ...(input.sourceTaskId ? { sourceTaskId: input.sourceTaskId } : {}),
    checks,
    evidenceDigest,
    expiresAt: new Date(observedAt.getTime() + retentionDays * 24 * 60 * 60 * 1000),
  }
}

/** A receipt is reusable only for the exact archive metadata snapshot it describes. */
export function isHisBackupVerificationCurrent(
  receipt: { snapshotDigest: string },
  archive: HisBackupArchiveIdentity,
): boolean {
  return receipt.snapshotDigest === buildHisBackupSnapshotDigest(archive)
}
