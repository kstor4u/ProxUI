import { describe, expect, it } from 'vitest'
import { buildHisBackupRestorePreview } from './hisBackupRestorePreview'
import { buildHisBackupRestoreRunbook } from './hisBackupRestoreRunbook'

describe('HIS backup restore runbook', () => {
  it('exports source identity, metadata assessments and a non-executable checklist', () => {
    const preview = buildHisBackupRestorePreview({
      serviceId: 'docker',
      serviceName: 'Docker',
      backupScope: ['Volumes persistants'],
      restoreNotes: ['Restaurer les bases avant les applications.'],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: Date.now() / 1000, size: 1024, vmid: 103 },
      archiveCount: 2,
      retentionPolicy: { maxAgeDays: 7, minimumArchives: 2 },
    })
    const runbook = buildHisBackupRestoreRunbook(preview)
    expect(runbook).toContain('QEMU 103')
    expect(runbook).toContain('Identité source : matched')
    expect(runbook).toContain('Format : compatible')
    expect(runbook).toContain('Fraîcheur : within-policy')
    expect(runbook).toContain('Profondeur : meets-policy')
    expect(runbook).toContain('âge : 0 jours ; seuil : 7 jours')
    expect(runbook).toContain('archives visibles : 2 ; minimum : 2')
    expect(runbook).toContain('- [ ] Confirmer l’identité du serveur')
    expect(runbook).toContain('Aucune API de restauration n’a été appelée.')
  })

  it('neutralizes line breaks and table separators in operator-controlled text', () => {
    const preview = buildHisBackupRestorePreview({
      serviceId: 'docker',
      serviceName: 'Docker |\n## Injected heading',
      backupScope: ['Volumes |\n- Injected item'],
      restoreNotes: ['Note\n## Injected section <script>alert(1)</script>'],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/custom-backup-volume' },
    })
    const runbook = buildHisBackupRestoreRunbook(preview)
    expect(runbook).not.toContain('\n## Injected heading')
    expect(runbook).not.toContain('\n## Injected section')
    expect(runbook).not.toContain('|\n- Injected item')
    expect(runbook).toContain('Docker ## Injected heading')
    expect(runbook).not.toContain('<script>')
    expect(runbook).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })
})
