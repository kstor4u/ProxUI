import { describe, expect, it } from 'vitest'
import { buildHisBackupRestorePreview, isHisBackupRestorePreviewCurrent, isHisBackupRestorePreviewFresh, HIS_BACKUP_REVIEW_MAX_AGE_MS } from './hisBackupRestorePreview'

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
  it('compares archive filename and Proxmox VMID metadata to the exact source guest', () => {
    const matched = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'local:backup/vzdump-qemu-103-2026_12_22-01_00_00.vma.zst', vmid: 103 },
    })
    expect(matched.sourceIdentityAssessment.status).toBe('matched')

    const mismatch = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'local:backup/vzdump-lxc-104-2026_12_22-01_00_00.tar.zst', vmid: 104 },
    })
    expect(mismatch.sourceIdentityAssessment.status).toBe('mismatch')
    expect(mismatch.sourceIdentityAssessment.checks.every((check) => check.status === 'mismatch')).toBe(true)

    const unknown = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'custom-backup-volume' },
    })
    expect(unknown.sourceIdentityAssessment.status).toBe('unknown')
  })

  it('checks backup format family against the exact guest type', () => {
    const compatible = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst' },
    })
    expect(compatible.formatAssessment.status).toBe('compatible')
    expect(compatible.formatAssessment.format).toBe('vma.zst')

    const incompatible = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.tar.zst' },
    })
    expect(incompatible.formatAssessment.status).toBe('incompatible')

    const unknown = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'custom-backup-volume' },
    })
    expect(unknown.formatAssessment.status).toBe('unknown')
  })

  it('assesses archive freshness only when a configured retention policy exists', () => {
    const within = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: Date.now() / 1000 - 2 * 86400 },
      retentionPolicy: { maxAgeDays: 7, minimumArchives: 2 },
    })
    expect(within.freshnessAssessment.status).toBe('within-policy')
    expect(within.freshnessAssessment.ageDays).toBe(2)

    const beyond = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: Date.now() / 1000 - 10 * 86400 },
      retentionPolicy: { maxAgeDays: 7, minimumArchives: 2 },
    })
    expect(beyond.freshnessAssessment.status).toBe('beyond-policy')

    const unconfigured = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: Date.now() / 1000 - 2 * 86400 },
    })
    expect(unconfigured.freshnessAssessment.status).toBe('policy-unconfigured')
  })

  it('assesses visible backup depth against the configured minimum archive count', () => {
    const sufficient = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst' },
      archiveCount: 3, retentionPolicy: { maxAgeDays: 7, minimumArchives: 2 },
    })
    expect(sufficient.depthAssessment.status).toBe('meets-policy')

    const insufficient = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst' },
      archiveCount: 1, retentionPolicy: { maxAgeDays: 7, minimumArchives: 2 },
    })
    expect(insufficient.depthAssessment.status).toBe('below-policy')

    const unconfigured = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst' }, archiveCount: 1,
    })
    expect(unconfigured.depthAssessment.status).toBe('policy-unconfigured')
  })

  it('summarizes restore evidence without implying restore readiness or execution', () => {
    const aligned = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', vmid: 103, ctime: Date.now() / 1000 - 86400, size: 1024 },
      archiveCount: 2, retentionPolicy: { maxAgeDays: 7, minimumArchives: 2 },
    })
    expect(aligned.evidenceAssessment.status).toBe('metadata-aligned')
    expect(aligned.evidenceAssessment.reasons).toEqual([])

    const inconsistent = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-lxc-104.tar.zst', vmid: 104, ctime: Date.now() / 1000 - 86400, size: 1024 },
      archiveCount: 1, retentionPolicy: { maxAgeDays: 7, minimumArchives: 2 },
    })
    expect(inconsistent.evidenceAssessment.status).toBe('inconsistent')
    expect(inconsistent.evidenceAssessment.reasons.length).toBeGreaterThan(0)

    const review = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'custom-backup-volume' },
    })
    expect(review.evidenceAssessment.status).toBe('review-required')
    expect(review.executionAvailable).toBe(false)
  })

  it('validates retention policy state and threshold values before using them', () => {
    const disabled = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: Date.now() / 1000 - 86400 },
      archiveCount: 3, retentionPolicy: { enabled: false, maxAgeDays: 7, minimumArchives: 2 },
    })
    expect(disabled.policyAssessment.status).toBe('disabled')
    expect(disabled.freshnessAssessment.status).toBe('policy-disabled')
    expect(disabled.depthAssessment.status).toBe('policy-disabled')

    const invalid = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: Date.now() / 1000 - 86400 },
      archiveCount: 3, retentionPolicy: { enabled: true, maxAgeDays: 0, minimumArchives: -1 },
    })
    expect(invalid.policyAssessment.status).toBe('invalid')
    expect(invalid.freshnessAssessment.status).toBe('invalid-policy')
    expect(invalid.depthAssessment.status).toBe('invalid-policy')
    expect(invalid.evidenceAssessment.status).toBe('review-required')
    expect(invalid.evidenceAssessment.reasons).toContain('La politique de rétention est invalide.')
  })

  it('invalidates a review preview when archive, inventory depth or policy provenance changes', () => {
    const input = {
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu' as const, vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst', ctime: 1797901200, size: 1024, vmid: 103 },
      archiveCount: 2,
      retentionPolicy: { enabled: true, maxAgeDays: 7, minimumArchives: 2, updatedAt: '2026-12-22T09:00:00.000Z' },
    }
    const preview = buildHisBackupRestorePreview(input)
    expect(isHisBackupRestorePreviewCurrent(preview, input)).toBe(true)
    expect(isHisBackupRestorePreviewCurrent(preview, { ...input, archiveCount: 1 })).toBe(false)
    expect(isHisBackupRestorePreviewCurrent(preview, { ...input, archive: { ...input.archive, size: 2048 } })).toBe(false)
    expect(isHisBackupRestorePreviewCurrent(preview, { ...input, retentionPolicy: { ...input.retentionPolicy, updatedAt: '2026-12-22T10:00:00.000Z' } })).toBe(false)
    expect(isHisBackupRestorePreviewCurrent(preview, { ...input, retentionPolicy: { ...input.retentionPolicy, maxAgeDays: 14 } })).toBe(false)
  })

  it('expires restore review evidence when the source observation is absent, future-dated or older than five minutes', () => {
    const observedAt = '2026-12-22T10:00:00.000Z'
    const preview = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst' }, sourceObservedAt: observedAt,
    })
    const observedMs = Date.parse(observedAt)
    expect(isHisBackupRestorePreviewFresh(preview, observedMs + HIS_BACKUP_REVIEW_MAX_AGE_MS)).toBe(true)
    expect(isHisBackupRestorePreviewFresh(preview, observedMs + HIS_BACKUP_REVIEW_MAX_AGE_MS + 1)).toBe(false)
    expect(isHisBackupRestorePreviewFresh(preview, observedMs - 1)).toBe(false)

    const missing = buildHisBackupRestorePreview({
      serviceId: 'docker', serviceName: 'Docker', backupScope: [], restoreNotes: [],
      target: { serverId: 'srv-1', node: 'pve1', type: 'qemu', vmid: 103 },
      archive: { volid: 'backup/vzdump-qemu-103.vma.zst' },
    })
    expect(isHisBackupRestorePreviewFresh(missing, observedMs)).toBe(false)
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
