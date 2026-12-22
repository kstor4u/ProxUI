export type HisBackupRestorePreviewInput = {
  serviceId: string
  serviceName: string
  backupScope: string[]
  restoreNotes: string[]
  target: { serverId: string; node: string; type: 'qemu' | 'lxc'; vmid: number }
  archive: { volid: string; ctime?: number; size?: number; vmid?: number; format?: string }
  retentionPolicy?: { enabled?: boolean; maxAgeDays: number; minimumArchives: number; updatedAt?: string }
  archiveCount?: number
  sourceObservedAt?: string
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
  policyAssessment: { status: 'valid' | 'disabled' | 'unconfigured' | 'invalid'; checks: Array<{ field: 'maxAgeDays' | 'minimumArchives' | 'enabled'; status: 'valid' | 'disabled' | 'missing' | 'invalid'; detail: string }> }
  depthAssessment: {
    status: 'meets-policy' | 'below-policy' | 'policy-unconfigured' | 'policy-disabled' | 'invalid-policy' | 'unknown'
    archiveCount?: number
    minimumArchives?: number
    detail: string
  }
  freshnessAssessment: {
    status: 'within-policy' | 'beyond-policy' | 'unknown' | 'policy-unconfigured' | 'policy-disabled' | 'invalid-policy'
    ageDays?: number
    maxAgeDays?: number
    detail: string
  }
  formatAssessment: {
    status: 'compatible' | 'incompatible' | 'unknown'
    format?: string
    detail: string
  }
  sourceIdentityAssessment: {
    status: 'matched' | 'mismatch' | 'unknown'
    checks: Array<{ field: 'archive-name' | 'metadata-vmid'; status: 'matched' | 'mismatch' | 'unknown'; detail: string }>
  }
  evidenceAssessment: { status: 'metadata-aligned' | 'review-required' | 'inconsistent'; reasons: string[] }
  sourceSnapshot: {
    target: HisBackupRestorePreviewInput['target']
    archive: HisBackupRestorePreviewInput['archive']
    archiveCount: number | null
    observedAt: string | null
    retentionPolicy: { enabled: boolean; maxAgeDays: number; minimumArchives: number; updatedAt?: string } | null
  }
  integrityVerified: false
  executionAvailable: false
}

export const HIS_BACKUP_REVIEW_MAX_AGE_MS = 5 * 60 * 1000

export function isHisBackupRestorePreviewFresh(preview: HisBackupRestorePreview, now = Date.now()): boolean {
  const observedAt = preview.sourceSnapshot.observedAt ? Date.parse(preview.sourceSnapshot.observedAt) : Number.NaN
  return Number.isFinite(observedAt) && observedAt <= now && now - observedAt <= HIS_BACKUP_REVIEW_MAX_AGE_MS
}

export function isHisBackupRestorePreviewCurrent(preview: HisBackupRestorePreview, current: HisBackupRestorePreviewInput): boolean {
  const currentPreview = buildHisBackupRestorePreview(current)
  return JSON.stringify(preview.sourceSnapshot) === JSON.stringify(currentPreview.sourceSnapshot)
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
  const policyChecks: HisBackupRestorePreview['policyAssessment']['checks'] = input.retentionPolicy === undefined
    ? [{ field: 'enabled', status: 'missing', detail: 'Aucune politique de rétention n’est configurée.' }]
    : [
      input.retentionPolicy.enabled === false
        ? { field: 'enabled', status: 'disabled', detail: 'La politique de rétention est désactivée.' }
        : { field: 'enabled', status: 'valid', detail: 'La politique de rétention est activée.' },
      Number.isSafeInteger(input.retentionPolicy.maxAgeDays) && input.retentionPolicy.maxAgeDays > 0
        ? { field: 'maxAgeDays', status: 'valid', detail: 'Le seuil maximal d’âge est un entier strictement positif.' }
        : { field: 'maxAgeDays', status: 'invalid', detail: 'Le seuil maximal d’âge doit être un entier strictement positif.' },
      Number.isSafeInteger(input.retentionPolicy.minimumArchives) && input.retentionPolicy.minimumArchives > 0
        ? { field: 'minimumArchives', status: 'valid', detail: 'Le minimum d’archives est un entier strictement positif.' }
        : { field: 'minimumArchives', status: 'invalid', detail: 'Le minimum d’archives doit être un entier strictement positif.' },
    ]
  const policyStatus = input.retentionPolicy === undefined ? 'unconfigured'
    : input.retentionPolicy.enabled === false ? 'disabled'
      : policyChecks.some((check) => check.status === 'invalid') ? 'invalid' : 'valid'
  const depthStatus = policyStatus === 'unconfigured' ? 'policy-unconfigured'
    : policyStatus === 'disabled' ? 'policy-disabled'
      : policyStatus === 'invalid' ? 'invalid-policy'
        : input.archiveCount === undefined || !Number.isSafeInteger(input.archiveCount) || input.archiveCount < 0
          ? 'unknown'
          : input.archiveCount >= input.retentionPolicy!.minimumArchives ? 'meets-policy' : 'below-policy'
  const depthDetail = depthStatus === 'meets-policy'
    ? 'Le nombre d’archives visibles atteint le minimum configuré.'
    : depthStatus === 'below-policy'
      ? 'Le nombre d’archives visibles est inférieur au minimum configuré.'
      : depthStatus === 'policy-unconfigured' ? 'Aucun minimum d’archives configuré pour ce service.'
        : depthStatus === 'policy-disabled' ? 'La politique de rétention est désactivée.'
          : depthStatus === 'invalid-policy' ? 'La politique de rétention contient des seuils invalides.'
            : 'Le nombre d’archives visibles ne peut pas être évalué.'
  const ageDays = input.archive.ctime !== undefined && Number.isFinite(input.archive.ctime) && input.archive.ctime > 0
    ? Math.floor((Date.now() / 1000 - input.archive.ctime) / 86400) : undefined
  const freshnessStatus = policyStatus === 'unconfigured' ? 'policy-unconfigured'
    : policyStatus === 'disabled' ? 'policy-disabled'
      : policyStatus === 'invalid' ? 'invalid-policy'
        : ageDays === undefined || ageDays < 0 ? 'unknown'
          : ageDays <= input.retentionPolicy!.maxAgeDays ? 'within-policy' : 'beyond-policy'
  const freshnessDetail = freshnessStatus === 'within-policy'
    ? 'L’âge de l’archive respecte le seuil de rétention configuré.'
    : freshnessStatus === 'beyond-policy'
      ? 'L’archive dépasse l’âge maximal configuré pour les sauvegardes.'
      : freshnessStatus === 'policy-unconfigured' ? 'Aucun seuil de rétention configuré pour ce service.'
        : freshnessStatus === 'policy-disabled' ? 'La politique de rétention est désactivée.'
          : freshnessStatus === 'invalid-policy' ? 'La politique de rétention contient des seuils invalides.'
            : 'L’âge de l’archive ne peut pas être évalué à partir des métadonnées.'
  const archiveIdentity = input.archive.volid.match(/vzdump-(qemu|lxc)-(\d+)(?:-|\.|$)/i)
  const archiveGuestType = archiveIdentity?.[1]?.toLowerCase()
  const archiveVmid = archiveIdentity ? Number(archiveIdentity[2]) : undefined
  const identityChecks: HisBackupRestorePreview['sourceIdentityAssessment']['checks'] = [
    archiveGuestType && archiveVmid !== undefined
      ? archiveGuestType === input.target.type && archiveVmid === input.target.vmid
        ? { field: 'archive-name', status: 'matched', detail: 'Le nom de l’archive indique le type et le VMID attendus.' }
        : { field: 'archive-name', status: 'mismatch', detail: 'Le nom de l’archive indique un type ou VMID différent de la source attendue.' }
      : { field: 'archive-name', status: 'unknown', detail: 'Le nom de l’archive ne permet pas d’extraire un type et un VMID.' },
    input.archive.vmid === undefined
      ? { field: 'metadata-vmid', status: 'unknown', detail: 'Le VMID des métadonnées Proxmox est absent.' }
      : Number.isSafeInteger(input.archive.vmid) && input.archive.vmid > 0 && input.archive.vmid === input.target.vmid
        ? { field: 'metadata-vmid', status: 'matched', detail: 'Le VMID des métadonnées correspond à la source attendue.' }
        : { field: 'metadata-vmid', status: 'mismatch', detail: 'Le VMID des métadonnées ne correspond pas à la source attendue ou est invalide.' },
  ]
  const inferredFormat = input.archive.format?.trim().toLowerCase().replace(/^\./, '')
    ?? input.archive.volid.match(/\.(vma|tar)(?:\.(gz|lzo|zst))?$/i)?.slice(1).filter(Boolean).join('.').toLowerCase()
  const normalizedFormat = inferredFormat?.replace(/^\./, '')
  const compatibleFormats = input.target.type === 'qemu'
    ? new Set(['vma', 'vma.gz', 'vma.lzo', 'vma.zst'])
    : new Set(['tar', 'tar.gz', 'tar.lzo', 'tar.zst'])
  const knownFormats = new Set(['vma', 'vma.gz', 'vma.lzo', 'vma.zst', 'tar', 'tar.gz', 'tar.lzo', 'tar.zst'])
  const formatStatus = !normalizedFormat || !knownFormats.has(normalizedFormat) ? 'unknown'
    : compatibleFormats.has(normalizedFormat) ? 'compatible' : 'incompatible'
  const formatDetail = formatStatus === 'compatible'
    ? 'Le format déclaré est compatible avec le type de l’invité source.'
    : formatStatus === 'incompatible'
      ? 'Le format déclaré appartient à une autre famille de sauvegarde que le type de l’invité source.'
      : 'Le format de sauvegarde est absent ou non reconnu ; sa compatibilité reste à vérifier.'
  const identityStatus = identityChecks.some((check) => check.status === 'mismatch') ? 'mismatch'
    : identityChecks.every((check) => check.status === 'matched') ? 'matched' : 'unknown'
  const metadataStatus = metadataChecks.some((check) => check.status === 'invalid') ? 'invalid'
    : metadataChecks.some((check) => check.status === 'missing') ? 'incomplete' : 'complete'
  const evidenceReasons: string[] = []
  if (identityStatus !== 'matched') evidenceReasons.push(identityStatus === 'mismatch' ? 'L’identité de l’archive ne correspond pas à la source.' : 'L’identité de l’archive reste à confirmer.')
  if (formatStatus !== 'compatible') evidenceReasons.push(formatStatus === 'incompatible' ? 'Le format est incompatible avec le type d’invité.' : 'Le format de l’archive reste à confirmer.')
  if (metadataStatus !== 'complete') evidenceReasons.push(metadataStatus === 'invalid' ? 'Les métadonnées date/taille sont invalides.' : 'Les métadonnées date/taille sont incomplètes.')
  if (freshnessStatus !== 'within-policy') evidenceReasons.push(freshnessStatus === 'beyond-policy' ? 'La fraîcheur dépasse la politique configurée.' : freshnessStatus === 'invalid-policy' ? 'La politique de rétention est invalide.' : freshnessStatus === 'policy-disabled' ? 'La politique de rétention est désactivée.' : freshnessStatus === 'policy-unconfigured' ? 'La politique de rétention n’est pas configurée.' : 'La fraîcheur ne peut pas être validée selon une politique configurée.')
  if (depthStatus !== 'meets-policy') evidenceReasons.push(depthStatus === 'below-policy' ? 'La profondeur visible est inférieure à la politique.' : depthStatus === 'invalid-policy' ? 'La politique de rétention est invalide.' : depthStatus === 'policy-disabled' ? 'La politique de rétention est désactivée.' : depthStatus === 'policy-unconfigured' ? 'La politique de rétention n’est pas configurée.' : 'La profondeur ne peut pas être validée selon une politique configurée.')
  const inconsistent = identityStatus === 'mismatch' || formatStatus === 'incompatible' || metadataStatus === 'invalid' || freshnessStatus === 'beyond-policy' || depthStatus === 'below-policy'
  const evidenceStatus = inconsistent ? 'inconsistent'
    : evidenceReasons.length ? 'review-required' : 'metadata-aligned'
  return {
    id: [input.serviceId, input.target.serverId, input.target.node, input.target.type, input.target.vmid, input.archive.volid].join(':'),
    serviceId: input.serviceId,
    serviceName: input.serviceName,
    target: { ...input.target },
    archive: { ...input.archive },
    scope: [...input.backupScope],
    restoreNotes: [...input.restoreNotes],
    metadataAssessment: { status: metadataStatus, checks: metadataChecks },
    sourceIdentityAssessment: { status: identityStatus, checks: identityChecks },
    policyAssessment: { status: policyStatus, checks: policyChecks },
    depthAssessment: { status: depthStatus, ...(input.archiveCount !== undefined ? { archiveCount: input.archiveCount } : {}), ...(input.retentionPolicy ? { minimumArchives: input.retentionPolicy.minimumArchives } : {}), detail: depthDetail },
    freshnessAssessment: { status: freshnessStatus, ...(ageDays !== undefined ? { ageDays } : {}), ...(input.retentionPolicy ? { maxAgeDays: input.retentionPolicy.maxAgeDays } : {}), detail: freshnessDetail },
    formatAssessment: { status: formatStatus, ...(normalizedFormat ? { format: normalizedFormat } : {}), detail: formatDetail },
    evidenceAssessment: { status: evidenceStatus, reasons: evidenceReasons },
    sourceSnapshot: {
      target: { ...input.target },
      archive: { ...input.archive },
      archiveCount: input.archiveCount ?? null,
      observedAt: input.sourceObservedAt ?? null,
      retentionPolicy: input.retentionPolicy ? {
        enabled: input.retentionPolicy.enabled !== false,
        maxAgeDays: input.retentionPolicy.maxAgeDays,
        minimumArchives: input.retentionPolicy.minimumArchives,
        ...(input.retentionPolicy.updatedAt ? { updatedAt: input.retentionPolicy.updatedAt } : {}),
      } : null,
    },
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
