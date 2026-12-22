import { describe, expect, it } from 'vitest'
import { buildHisBackupRestorePreview, type HisBackupRestorePreviewInput } from './backup-restore-preview.js'

const input = (): HisBackupRestorePreviewInput => ({
  archive: {
    volid: 'backup:backup/vzdump-qemu-104.vma.zst',
    node: 'pve-a',
    storage: 'backup',
    sizeBytes: 10_000,
    guestType: 'qemu',
    sourceVmid: 104,
    networkBridges: ['vmbr0'],
    dependencies: ['docker'],
  },
  target: {
    node: 'pve-b',
    storage: 'local-lvm',
    storageEnabled: true,
    availableBytes: 20_000,
    existingVmids: [100, 101],
    availableBridges: ['vmbr0', 'vmbr1'],
    knownServices: ['docker'],
  },
  targetVmid: 204,
})

describe('HIS backup restore preview', () => {
  it('reports a complete read-only preview when every inventory check is known', () => {
    const preview = buildHisBackupRestorePreview(input())
    expect(preview.readyForHumanReview).toBe(true)
    expect(preview.executionAvailable).toBe(false)
    expect(preview.blockers).toEqual([])
    expect(preview.unknowns).toEqual([])
  })

  it('blocks an existing target ID, disabled storage and insufficient capacity', () => {
    const value = input()
    value.target.existingVmids = [204]
    value.target.storageEnabled = false
    value.target.availableBytes = 1
    const preview = buildHisBackupRestorePreview(value)
    expect(preview.blockers).toEqual(['target-id', 'target-storage', 'capacity'])
    expect(preview.readyForHumanReview).toBe(false)
  })

  it('keeps missing inventory as unknown rather than passing checks', () => {
    const value = input()
    delete value.target.existingVmids
    delete value.target.availableBytes
    delete value.target.availableBridges
    delete value.target.knownServices
    const preview = buildHisBackupRestorePreview(value)
    expect(preview.readyForHumanReview).toBe(false)
    expect(preview.unknowns).toEqual(['target-id', 'capacity', 'network-bridges', 'dependencies'])
  })

  it('does not imply that an inventory dependency proves runtime health', () => {
    const preview = buildHisBackupRestorePreview(input())
    expect(preview.checks.find((check) => check.code === 'dependencies')?.summary).toContain('runtime health is not proven')
  })

  it('blocks malformed archive identities and missing required bridges', () => {
    const value = input()
    value.archive.volid = 'bad archive'
    value.target.availableBridges = []
    const preview = buildHisBackupRestorePreview(value)
    expect(preview.blockers).toContain('target-id')
    expect(preview.blockers).toContain('network-bridges')
  })
})
