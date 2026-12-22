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
  executionAvailable: false
}

export function buildHisBackupRestorePreview(input: HisBackupRestorePreviewInput): HisBackupRestorePreview {
  return {
    id: [input.serviceId, input.target.serverId, input.target.node, input.target.type, input.target.vmid, input.archive.volid].join(':'),
    serviceId: input.serviceId,
    serviceName: input.serviceName,
    target: { ...input.target },
    archive: { ...input.archive },
    scope: [...input.backupScope],
    restoreNotes: [...input.restoreNotes],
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
