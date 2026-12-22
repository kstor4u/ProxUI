export interface HisOperatorChangePlanRunbookDraft {
  previewId: string
  findingId: string
  serviceId: string
  kind: string
  planDigest: string
  sourceJobId: string
  routeSnapshotDigest: string
  sourceObservedAt?: string
  sourceReviewedAt?: string
  staleReason?: 'observation-missing' | 'observation-stale' | 'observation-superseded' | 'review-missing' | 'snapshot-changed'
  staleAt?: string
  proposal: Record<string, string | number | string[]>
  preconditions: string[]
  impacts: string[]
  rollback: string
  status: string
  executionAvailable: false
  expiresAt: string
}

function staleReasonLabel(reason: HisOperatorChangePlanRunbookDraft['staleReason']): string {
  switch (reason) {
    case 'observation-missing': return 'aucune observation SWAG disponible'
    case 'observation-stale': return 'observation SWAG périmée ou horodatage invalide'
    case 'observation-superseded': return 'une nouvelle sonde SWAG est arrivée après la revue'
    case 'review-missing': return 'empreinte de revue manquante'
    case 'snapshot-changed': return 'empreinte SWAG différente de celle de la revue'
    default: return 'cause précise non enregistrée'
  }
}

function safe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|').slice(0, 1000)
}

export function buildHisOperatorChangePlanRunbook(draft: HisOperatorChangePlanRunbookDraft): string {
  const proposal = Object.entries(draft.proposal)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `- **${safe(key)}** : ${safe(Array.isArray(value) ? value.join(', ') : String(value))}`)
  return [
    '# HIS — Dossier de revue manuelle',
    '',
    '> Document de préparation uniquement. Aucune commande ni exécution n’est autorisée par ce dossier.',
    '',
    `- Service : ${safe(draft.serviceId)}`,
    `- Type : ${safe(draft.kind)}`,
    `- Prévisualisation : ${safe(draft.previewId)}`,
    `- Digest du plan SHA-256 : ${safe(draft.planDigest)}`,
    `- Sonde SWAG source : ${safe(draft.sourceJobId)}`,
    `- Empreinte SWAG SHA-256 : ${safe(draft.routeSnapshotDigest)}`,
    `- Observation source enregistrée le : ${safe(draft.sourceObservedAt ?? 'Non disponible')}`,
    `- Revue administrateur enregistrée le : ${safe(draft.sourceReviewedAt ?? 'Non disponible')}`,
    `- État : ${safe(draft.status)}`,
    ...(draft.status === 'stale' ? [`- Motif d’invalidation : ${safe(staleReasonLabel(draft.staleReason))}.`, `- Date d’invalidation : ${safe(draft.staleAt ?? 'Non disponible')}`, '- Une nouvelle observation et une nouvelle revue administrateur sont nécessaires.'] : []),
    `- Expiration : ${safe(draft.expiresAt)}`,
    '- Exécution disponible : non',
    '',
    '## Proposition explicite',
    ...proposal,
    '',
    '## Préconditions à vérifier',
    ...draft.preconditions.map((item) => `- [ ] ${safe(item)}`),
    '',
    '## Impacts à accepter',
    ...draft.impacts.map((item) => `- [ ] ${safe(item)}`),
    '',
    '## Retour arrière',
    safe(draft.rollback),
    '',
    '## Limites',
    '- Vérifier chaque cible depuis les réseaux et services concernés avant toute action.',
    '- Ne pas considérer le statut de revue manuelle comme une autorisation d’exécution.',
    '- Toute modification doit être effectuée manuellement hors ProxUI selon les procédures d’exploitation approuvées.',
    '- Aucune action automatique DNS, TLS, SWAG, Proxmox ou agent n’est incluse.',
    '',
  ].join('\n')
}
