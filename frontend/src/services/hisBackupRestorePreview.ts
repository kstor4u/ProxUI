export type HisBackupRestorePreviewInput = {
  serviceId: string
  serviceName: string
  backupScope: string[]
  restoreNotes: string[]
  target: { serverId: string; node: string; type: 'qemu' | 'lxc'; vmid: number }
  archive: { volid: string; ctime?: number; size?: number }
}

export type HisBackupRestorePreview = {
  id: string
  serviceId: string
  serviceName: string
  target: HisBackupRestorePreviewInput['target']
  archive: HisBackupRestorePreviewInput['archive']
  scope: string[]
  restoreNotes: string[]
  checks: string[]
  metadataAssessment: {
    status: 'complete' | 'incomplete' | 'invalid'
    checks: Array<{ field: 'ctime' | 'size'; status: 'valid' | 'missing' | 'invalid'; detail: string }>
  }
  integrityVerified: false
  executionAvailable: false
}

export function buildHisBackupRestorePreview(input: HisBackupRestorePreviewInput): HisBackupRestorePreview {
  const metadataChecks: HisBackupRestorePreview['metadataAssessment']['checks'] = [
    input.archive.ctime === undefined
      ? { field: 'ctime', status: 'missing', detail: 'Date de création absente des métadonnées Proxmox.' }
      : Number.isFinite(input.archive.ctime) && input.archive.ctime > 0 && input.archive.ctime <= Date.now() / 1000 + 300
        ? { field: 'ctime', status: 'valid', detail: 'Date de création présente et plausible.' }
        : { field: 'ctime', status: 'invalid', detail: 'Date de création invalide ou située dans le futur.' },
    input.archive.size === undefined
      ? { field: 'size', status: 'missing', detail: 'Taille absente des métadonnées Proxmox.' }
      : Number.isSafeInteger(input.archive.size) && input.archive.size > 0
        ? { field: 'size', status: 'valid', detail: 'Taille présente et strictement positive.' }
        : { field: 'size', status: 'invalid', detail: 'Taille invalide ou non positive.' },
  ]
  const metadataStatus = metadataChecks.some((check) => check.status === 'invalid') ? 'invalid'
    : metadataChecks.some((check) => check.status === 'missing') ? 'incomplete' : 'complete'
  return {
    id: [input.serviceId, input.target.serverId, input.target.node, input.target.type, input.target.vmid, input.archive.volid].join(':'),
    serviceId: input.serviceId,
    serviceName: input.serviceName,
    target: { ...input.target },
    archive: { ...input.archive },
    scope: [...input.backupScope],
    restoreNotes: [...input.restoreNotes],
    metadataAssessment: { status: metadataStatus, checks: metadataChecks },
    integrityVerified: false,
    checks: [
      'Confirmer l’identité du serveur, du nœud, du type et du VMID source.',
      'Vérifier la date, la taille et l’intégrité de l’archive depuis le stockage Proxmox.',
      'Définir une cible de restauration distincte et vérifier la disponibilité de son VMID.',
      'Vérifier les dépendances, montages, secrets et cohérence des données applicatives.',
      'Faire approuver le plan et prévoir une procédure de retour arrière avant toute restauration.',
    ],
    executionAvailable: false,
  }
}
