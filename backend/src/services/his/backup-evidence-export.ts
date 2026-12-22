export type HisBackupEvidenceExportRecord = {
  snapshotDigest: string
  archive: {
    serverId: string
    node: string
    storage: string
    volid: string
    format?: string
    size?: number
    ctime?: number
    vmid?: number
  }
  method: 'metadata-check' | 'proxmox-verify' | 'application-check' | 'restore-test'
  status: 'verified' | 'failed' | 'unknown'
  evidenceLevel: 'present' | 'metadata-valid' | 'integrity-verified' | 'application-consistent' | 'restore-tested' | 'unknown' | 'failed'
  observedAt: Date | string
  evidenceDigest: string
  expiresAt: Date | string
}

function safeText(value: string, max = 512): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').replace(/[<>]/g, '').slice(0, max)
}

function markdownCell(value: string): string {
  return safeText(value).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ')
}

/** Export only an allowlisted evidence projection; never exports owner IDs, task IDs, checks or credentials. */
export function buildHisBackupEvidenceExport(input: {
  serverId: string
  node: string
  storage: string
  volid: string
  records: HisBackupEvidenceExportRecord[]
  generatedAt?: Date
}) {
  if (!input.serverId || !input.node || !input.storage || !input.volid || input.records.length > 100) {
    throw new Error('Invalid backup evidence export scope')
  }
  const generatedAt = input.generatedAt ?? new Date()
  if (!Number.isFinite(generatedAt.getTime())) throw new Error('Invalid backup evidence export timestamp')
  const records = input.records
    .filter((record) => record.archive.serverId === input.serverId
      && record.archive.node === input.node
      && record.archive.storage === input.storage
      && record.archive.volid === input.volid)
    .map((record) => ({
      snapshotDigest: record.snapshotDigest,
      archive: {
        serverId: safeText(record.archive.serverId, 128),
        node: safeText(record.archive.node, 64),
        storage: safeText(record.archive.storage, 64),
        volid: safeText(record.archive.volid),
        ...(record.archive.format ? { format: safeText(record.archive.format, 32) } : {}),
        ...(Number.isFinite(record.archive.size) ? { size: record.archive.size } : {}),
        ...(Number.isFinite(record.archive.ctime) ? { ctime: record.archive.ctime } : {}),
        ...(Number.isFinite(record.archive.vmid) ? { vmid: record.archive.vmid } : {}),
      },
      method: record.method,
      status: record.status,
      evidenceLevel: record.evidenceLevel,
      observedAt: new Date(record.observedAt).toISOString(),
      evidenceDigest: record.evidenceDigest,
      expiresAt: new Date(record.expiresAt).toISOString(),
    }))
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.evidenceDigest.localeCompare(b.evidenceDigest))
  const document = {
    schemaVersion: 1 as const,
    generatedAt: generatedAt.toISOString(),
    archive: {
      serverId: safeText(input.serverId, 128),
      node: safeText(input.node, 64),
      storage: safeText(input.storage, 64),
      volid: safeText(input.volid),
    },
    recordCount: records.length,
    records,
    limitations: [
      'The export contains recorded evidence only; it does not perform a verification.',
      'A metadata check does not prove archive integrity or restore capability.',
      'A restore-tested result applies only to the exact archive snapshot and recorded test.',
      'Free-form check output, task identifiers, owner identifiers and credentials are intentionally excluded.',
    ],
  }
  const lines = [
    '# ProxUI — backup evidence dossier',
    '',
    `- Schema: ${document.schemaVersion}`,
    `- Generated: ${document.generatedAt}`,
    `- Archive: ${markdownCell(document.archive.volid)}`,
    `- Server / node / storage: ${markdownCell(document.archive.serverId)} / ${markdownCell(document.archive.node)} / ${markdownCell(document.archive.storage)}`,
    `- Evidence records: ${document.recordCount}`,
    '',
    '| Observed at | Method | Status | Evidence level | Snapshot SHA-256 | Evidence SHA-256 | Expires at |',
    '|---|---|---|---|---|---|---|',
    ...records.map((record) => `| ${record.observedAt} | ${record.method} | ${record.status} | ${record.evidenceLevel} | ${record.snapshotDigest} | ${record.evidenceDigest} | ${record.expiresAt} |`),
    '',
    '## Limitations',
    ...document.limitations.map((limitation) => `- ${limitation}`),
    '',
  ]
  return { json: document, markdown: lines.join('\\n') }
}
