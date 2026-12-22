import { describe, expect, it } from 'vitest'
import { buildHisBackupSnapshotDigest, classifyHisBackupVerification } from './backup-verification.js'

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
})
