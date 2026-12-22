import type { HisBackupRestorePreview } from './hisBackupRestorePreview'

function safe(value: unknown): string {
  return String(value ?? 'Non disponible').replace(/[|\r\n\t]/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\s+/g, ' ').trim().slice(0, 500)
}

export function buildHisBackupRestoreRunbook(preview: HisBackupRestorePreview): string {
  return [
    '# Dossier de revue — restauration HIS',
    '',
    '> Prévisualisation non exécutable. Ce document ne constitue pas une autorisation de restauration.',
    '',
    '## Identité source',
    `- Service : ${safe(preview.serviceName)} (${safe(preview.serviceId)})`,
    `- Serveur : ${safe(preview.target.serverId)}`,
    `- Nœud : ${safe(preview.target.node)}`,
    `- Invité : ${safe(preview.target.type.toUpperCase())} ${safe(preview.target.vmid)}`,
    `- Archive : ${safe(preview.archive.volid)}`,
    `- VMID des métadonnées : ${safe(preview.archive.vmid)}`,
    '',
    '## Synthèse des preuves',
    `- Évaluation globale : ${safe(preview.evidenceAssessment.status)}`,
    ...(preview.evidenceAssessment.reasons.length ? preview.evidenceAssessment.reasons.map((reason) => `- À traiter : ${safe(reason)}`) : ['- Aucun écart détecté dans les métadonnées évaluées.']),
    '- Cette synthèse ne prouve ni l’intégrité ni la restaurabilité de l’archive.',
    '',
    '## Évaluations de métadonnées',
    `- Identité source : ${safe(preview.sourceIdentityAssessment.status)}`,
    ...preview.sourceIdentityAssessment.checks.map((check) => `- ${safe(check.field)} : ${safe(check.status)} — ${safe(check.detail)}`),
    `- Format : ${safe(preview.formatAssessment.status)} (${safe(preview.formatAssessment.format)}) — ${safe(preview.formatAssessment.detail)}`,
    `- Complétude : ${safe(preview.metadataAssessment.status)}`,
    ...preview.metadataAssessment.checks.map((check) => `- ${safe(check.field)} : ${safe(check.status)} — ${safe(check.detail)}`),
    `- Fraîcheur : ${safe(preview.freshnessAssessment.status)} (âge : ${safe(preview.freshnessAssessment.ageDays)} jours ; seuil : ${safe(preview.freshnessAssessment.maxAgeDays)} jours) — ${safe(preview.freshnessAssessment.detail)}`,
    `- Profondeur : ${safe(preview.depthAssessment.status)} (archives visibles : ${safe(preview.depthAssessment.archiveCount)} ; minimum : ${safe(preview.depthAssessment.minimumArchives)}) — ${safe(preview.depthAssessment.detail)}`,
    '- Intégrité de l’archive : non vérifiée',
    '',
    '## Périmètre applicatif déclaré',
    ...(preview.scope.length ? preview.scope.map((item) => `- ${safe(item)}`) : ['- Non renseigné']),
    '',
    '## Précautions',
    ...(preview.restoreNotes.length ? preview.restoreNotes.map((item) => `- ${safe(item)}`) : ['- Aucune précaution déclarée']),
    '',
    '## Contrôles préalables',
    ...preview.checks.map((check) => `- [ ] ${safe(check)}`),
    '',
    '## Limites',
    '- Aucun contenu d’archive n’a été lu ou vérifié.',
    '- Aucune cible de restauration n’a été réservée.',
    '- Aucune API de restauration n’a été appelée.',
    '- Une revue humaine et une procédure de retour arrière restent nécessaires.',
    '',
  ].join('\n')
}
