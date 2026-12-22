import { describe, expect, it } from 'vitest'
import { buildHisBackupRestorePreview } from './hisBackupRestorePreview'

describe('HIS backup restore preview', () => {
  it('binds the preview to the exact source archive and guest identity', () => {
    const preview = buildHisBackupRestorePreview({
      serviceId: 'docker',
      serviceName: 'Docker',
      backupScope: ['Volumes persistants', 'Bases applicatives'],
      restoreNotes: ['Restaurer les bases avant les applications.'],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: 1797901200, size: 1024 },
    })
    expect(preview.id).toContain('srv-1:pve1:qemu:103')
    expect(preview.target).toEqual({ serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 })
    expect(preview.archive.volid).toBe('backup/vzdump-qemu-103.vma.zst')
    expect(preview.scope).toEqual(['Volumes persistants', 'Bases applicatives'])
    expect(preview.executionAvailable).toBe(false)
    expect(preview.checks.length).toBeGreaterThanOrEqual(4)
  })

  it('does not imply an integrity check or an executable restore operation', () => {
    const preview = buildHisBackupRestorePreview({
      serviceId: 'swag',
      serviceName: 'SWAG',
      backupScope: ['Configuration et certificats'],
      restoreNotes: ['Protéger les clés privées.'],
      target: { serverId: 'srv-2', node: 'pve2', type: 'lxc', vmid: 101 },
      archive: { volid: 'backup/vzdump-lxc-101.tar.zst' },
    })
    expect(preview.archive.ctime).toBeUndefined()
    expect(preview.checks).toContain('Vérifier la date, la taille et l’intégrité de l’archive depuis le stockage Proxmox.')
    expect(preview.executionAvailable).toBe(false)
  })
  it('assesses metadata completeness without claiming archive integrity', () => {
    const complete = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: 1797901200, size: 1024 },
    })
    expect(complete.metadataAssessment.status).toBe('complete')
    expect(complete.metadataAssessment.checks.every((check) => check.status === 'valid')).toBe(true)
    expect(complete.integrityVerified).toBe(false)

    const incomplete = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst' },
    })
    expect(incomplete.metadataAssessment.status).toBe('incomplete')

    const invalid = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: Date.now() / 1000 + 3600, size: -1 },
    })
    expect(invalid.metadataAssessment.status).toBe('invalid')
  })

})
