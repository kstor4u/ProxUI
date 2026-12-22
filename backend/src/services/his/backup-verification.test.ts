import { describe, expect, it } from 'vitest'
import { buildHisBackupSnapshotDigest, buildHisBackupVerificationReceipt, classifyHisBackupVerification, isHisBackupVerificationCurrent } from './backup-verification.js'

const archive = {
  serverId: 'server-1',
  node: 'pve-1',
  storage: 'backup',
  volid: 'backup:backup/vzdump-qemu-101-2026_12_22-10_00_00.vma.zst',
  format: 'vma.zst',
  size: 1024,
  ctime: 1797933600,
  vmid: 101,
}

describe('HIS backup verification evidence', () => {
  it('creates a stable digest bound to the exact archive metadata', () => {
    const digest = buildHisBackupSnapshotDigest(archive)
    expect(digest).toMatch(/^[a-f0-9]{64}$/)
    expect(buildHisBackupSnapshotDigest(archive)).toBe(digest)
    expect(buildHisBackupSnapshotDigest({ ...archive, size: 2048 })).not.toBe(digest)
    expect(buildHisBackupSnapshotDigest({ ...archive, serverId: 'server-2' })).not.toBe(digest)
  })

  it('does not infer higher evidence levels from a weaker verification method', () => {
    expect(classifyHisBackupVerification('metadata-check', 'verified')).toBe('metadata-valid')
    expect(classifyHisBackupVerification('proxmox-verify', 'verified')).toBe('integrity-verified')
    expect(classifyHisBackupVerification('application-check', 'verified')).toBe('application-consistent')
    expect(classifyHisBackupVerification('restore-test', 'verified')).toBe('restore-tested')
    expect(classifyHisBackupVerification('restore-test', 'unknown')).toBe('unknown')
    expect(classifyHisBackupVerification('proxmox-verify', 'failed')).toBe('failed')
  })
  it('creates a bounded receipt and invalidates it when the exact archive changes', () => {
    const receipt = buildHisBackupVerificationReceipt({
      ownerId: 'owner-1',
      archive,
      method: 'proxmox-verify',
      status: 'verified',
      observedAt: '2026-12-22T10:05:00.000Z',
      sourceTaskId: 'UPID:pve-1:verify:1',
      checks: ['Verification completed\\nwithout errors'],
      retentionDays: 14,
    }, new Date('2026-12-22T10:06:00.000Z'))
    expect(receipt).toMatchObject({
      ownerId: 'owner-1',
      snapshotDigest: buildHisBackupSnapshotDigest(archive),
      evidenceLevel: 'integrity-verified',
      checks: ['Verification completed without errors'],
    })
    expect(receipt.evidenceDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(isHisBackupVerificationCurrent(receipt, archive)).toBe(true)
    expect(isHisBackupVerificationCurrent(receipt, { ...archive, size: 2048 })).toBe(false)
  })

  it('rejects future receipts and bounds retention and source references', () => {
    expect(() => buildHisBackupVerificationReceipt({
      ownerId: 'owner-1', archive, method: 'metadata-check', status: 'verified',
      observedAt: '2026-12-22T10:07:00.000Z',
    }, new Date('2026-12-22T10:06:00.000Z'))).toThrow()
    expect(() => buildHisBackupVerificationReceipt({
      ownerId: 'owner-1', archive, method: 'metadata-check', status: 'verified',
      observedAt: '2026-12-22T10:05:00.000Z', retentionDays: 400,
    }, new Date('2026-12-22T10:06:00.000Z'))).toThrow()
  })

})
