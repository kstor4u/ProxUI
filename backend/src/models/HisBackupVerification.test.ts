import { describe, expect, it } from 'vitest'
import { HisBackupVerification } from './HisBackupVerification.js'

const valid = {
  ownerId: '507f1f77bcf86cd799439011',
  snapshotDigest: 'a'.repeat(64),
  archive: {
    serverId: 'server-1',
    node: 'pve-1',
    storage: 'backup',
    volid: 'backup:backup/vzdump-qemu-101-2026_12_22-10_00_00.vma.zst',
    format: 'vma.zst',
    size: 1024,
    ctime: 1797933600,
    vmid: 101,
  },
  method: 'proxmox-verify',
  status: 'verified',
  evidenceLevel: 'integrity-verified',
  observedAt: new Date('2026-12-22T10:05:00.000Z'),
  sourceTaskId: 'UPID:pve-1:verify:1',
  checks: ['Proxmox verification task completed successfully.'],
  evidenceDigest: 'b'.repeat(64),
  expiresAt: new Date('2027-01-21T10:05:00.000Z'),
}

describe('HisBackupVerification model', () => {
  it('accepts a bounded verification receipt tied to an exact archive snapshot', async () => {
    const doc = new HisBackupVerification(valid)
    await expect(doc.validate()).resolves.toBeUndefined()
    expect(doc.snapshotDigest).toBe('a'.repeat(64))
  })

  it('rejects invalid archive identity and evidence digests', async () => {
    const doc = new HisBackupVerification({
      ...valid,
      snapshotDigest: 'invalid',
      evidenceDigest: 'invalid',
      archive: { ...valid.archive, vmid: 0 },
    })
    await expect(doc.validate()).rejects.toThrow()
  })

  it('keeps verification methods and evidence levels explicit', async () => {
    const doc = new HisBackupVerification({ ...valid, method: 'metadata-check', evidenceLevel: 'restore-tested' })
    await expect(doc.validate()).rejects.toThrow()
  })

  it('defines owner-scoped lookup and bounded retention indexes', () => {
    const indexes = HisBackupVerification.schema.indexes() as Array<[Record<string, number>, { expireAfterSeconds?: number }]>
    expect(indexes.some(([fields]) => fields.ownerId === 1 && fields.snapshotDigest === 1)).toBe(true)
    expect(indexes.some(([fields, options]) => fields.expiresAt === 1 && options.expireAfterSeconds === 0)).toBe(true)
  })
})
