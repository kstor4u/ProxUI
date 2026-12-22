import { describe, expect, it } from 'vitest'
import { buildHisBackupEvidenceExport, type HisBackupEvidenceExportRecord } from './backup-evidence-export.js'

const record = (overrides: Partial<HisBackupEvidenceExportRecord> = {}): HisBackupEvidenceExportRecord => ({
  snapshotDigest: 'a'.repeat(64),
  archive: { serverId: 'server-1', node: 'pve-1', storage: 'backup', volid: 'backup:backup/vzdump-qemu-101.vma.zst', size: 1024, vmid: 101 },
  method: 'proxmox-verify',
  status: 'verified',
  evidenceLevel: 'integrity-verified',
  observedAt: new Date('2026-12-22T10:00:00.000Z'),
  evidenceDigest: 'b'.repeat(64),
  expiresAt: new Date('2027-01-21T10:00:00.000Z'),
  ...overrides,
})

describe('HIS backup evidence export', () => {
  it('exports only evidence for the exact archive and orders records deterministically', () => {
    const result = buildHisBackupEvidenceExport({
      serverId: 'server-1', node: 'pve-1', storage: 'backup',
      volid: 'backup:backup/vzdump-qemu-101.vma.zst',
      records: [record({ observedAt: new Date('2026-12-22T11:00:00.000Z'), evidenceDigest: 'c'.repeat(64) }), record()],
      generatedAt: new Date('2026-12-22T12:00:00.000Z'),
    })
    expect(result.json.recordCount).toBe(2)
    expect(result.json.records[0].observedAt).toBe('2026-12-22T10:00:00.000Z')
    expect(result.json.schemaVersion).toBe(1)
    expect(result.markdown).toContain('backup evidence dossier')
  })

  it('excludes owner IDs, task IDs, free-form checks and credential-like values', () => {
    const value = record({
      sourceTaskId: 'UPID:pve-1:secret-task',
      checks: ['token=secret-value'],
    } as Partial<HisBackupEvidenceExportRecord>)
    const result = buildHisBackupEvidenceExport({
      serverId: 'server-1', node: 'pve-1', storage: 'backup',
      volid: 'backup:backup/vzdump-qemu-101.vma.zst', records: [value],
    })
    const serialized = JSON.stringify(result.json) + result.markdown
    expect(serialized).not.toContain('secret-value')
    expect(serialized).not.toContain('secret-task')
    expect(serialized).not.toContain('ownerId')
    expect(serialized).not.toContain('checks')
  })

  it('rejects invalid scope and excessive record counts', () => {
    expect(() => buildHisBackupEvidenceExport({
      serverId: '', node: 'pve-1', storage: 'backup', volid: 'x', records: [],
    })).toThrow()
    expect(() => buildHisBackupEvidenceExport({
      serverId: 'server-1', node: 'pve-1', storage: 'backup', volid: 'x',
      records: Array.from({ length: 101 }, () => record()),
    })).toThrow()
  })

  it('neutralizes line breaks and markdown table delimiters in archive identifiers', () => {
    const result = buildHisBackupEvidenceExport({
      serverId: 'server-1', node: 'pve-1', storage: 'backup',
      volid: 'backup:bad|value\\nsecond-line', records: [],
    })
    expect(result.markdown).not.toContain('|value')
    expect(result.markdown).toContain('value second-line')
    expect(result.markdown).not.toContain('\\nsecond-line')
  })
})
