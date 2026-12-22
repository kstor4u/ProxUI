export type HisDiagnosticSeverity = 'critical' | 'warning' | 'info'

export type HisOperatorFinding = {
  id: string
  severity: HisDiagnosticSeverity
  serviceId: string
  message: string
  detail?: string
  recommendation: string
}

type StatusJob = {
  status: string
  result?: {
    result: {
      state: string
      observedAt?: string
      routeInventory?: {
        status: 'complete' | 'partial' | 'unavailable'
        routes?: Array<{ domain: string; serviceId: string | null; certificateCoverage: 'covered' | 'not_covered' | 'unknown'; dnsStatus: 'resolved' | 'unresolved' | 'unknown' }>
        certificates: Array<{ name: string; expiresAt: string | null; state: 'valid' | 'expiring_soon' | 'expired' | 'unknown' }>
      }
    }
  }
}

type BackupArchive = { volid: string; ctime?: number; size?: number }
type BackupTarget = { key: string; label: string; backups: BackupArchive[]; error?: string }
type StatusHistoryObservation = { serviceId: string; guestId: number; state: string; observedAt: string }

const severityRank: Record<HisDiagnosticSeverity, number> = { critical: 0, warning: 1, info: 2 }

export function buildHisOperatorFindings(
  statusJobs: Record<string, StatusJob>,
  backupResults: Record<string, BackupTarget[]>,
  backupErrors: Record<string, string> = {},
  now = Date.now(),
  statusHistory: StatusHistoryObservation[] = [],
  backupPolicies: Record<string, { enabled: boolean; maxAgeDays: number; minimumArchives: number }> = {},
): HisOperatorFinding[] {
  const findings: HisOperatorFinding[] = []
  const add = (finding: HisOperatorFinding) => findings.push(finding)

  for (const [serviceId, job] of Object.entries(statusJobs)) {
    if (job.status === 'failed') {
      add({ id: `probe:${serviceId}`, severity: 'warning', serviceId, message: 'La sonde du service a échoué.', recommendation: 'Vérifier la connectivité de l’agent et relancer une observation.' })
      continue
    }
    if (job.status !== 'succeeded' || !job.result) continue
    const result = job.result.result
    if (result.observedAt) {
      const observedAt = Date.parse(result.observedAt)
      const freshnessLimitMs = serviceId === 'swag' ? 5 * 60_000 : 15 * 60_000
      if (Number.isFinite(observedAt) && now >= observedAt && now - observedAt > freshnessLimitMs) {
        add({
          id: `freshness:${serviceId}`,
          severity: 'warning',
          serviceId,
          message: 'Observation trop ancienne pour être considérée comme actuelle.',
          detail: result.observedAt,
          recommendation: 'Relancer une sonde en lecture seule avant de décider d’une intervention.',
        })
      }
    }
    if (result.state === 'stopped' || result.state === 'failed') {
      add({ id: `state:${serviceId}`, severity: 'critical', serviceId, message: 'Le service est arrêté ou en échec.', recommendation: 'Vérifier les journaux du service et ses dépendances avant toute action.' })
    } else if (result.state === 'degraded') {
      add({ id: `state:${serviceId}`, severity: 'warning', serviceId, message: 'Le service est dans un état dégradé.', recommendation: 'Examiner les composants signalés et confirmer leur disponibilité.' })
    }
    const inventory = result.routeInventory
    if (!inventory) continue
    if (inventory.status === 'unavailable') {
      add({ id: 'swag:inventory', severity: 'warning', serviceId: 'swag', message: 'L’inventaire des routes SWAG est indisponible.', recommendation: 'Vérifier la configuration Nginx et relancer la sonde SWAG.' })
      continue
    }
    if (inventory.status === 'partial') {
      add({ id: 'swag:partial', severity: 'info', serviceId: 'swag', message: 'L’inventaire SWAG est partiel ou contient des associations incertaines.', recommendation: 'Examiner les routes non attribuées et les métadonnées TLS inconnues.' })
    }
    for (const certificate of inventory.certificates) {
      if (certificate.state === 'expired') {
        add({ id: `certificate:${certificate.name}`, severity: 'critical', serviceId: 'swag', message: 'Certificat expiré.', detail: certificate.name, recommendation: 'Contrôler le renouvellement ACME et les journaux SWAG avant de réexposer les routes.' })
      } else if (certificate.state === 'expiring_soon') {
        add({ id: `certificate:${certificate.name}`, severity: 'warning', serviceId: 'swag', message: 'Certificat proche de l’expiration.', detail: certificate.name, recommendation: 'Vérifier le renouvellement automatique et la validation DNS/HTTP ACME.' })
      } else if (certificate.state === 'unknown') {
        add({ id: `certificate:${certificate.name}`, severity: 'info', serviceId: 'swag', message: 'Expiration du certificat non vérifiée.', detail: certificate.name, recommendation: 'Contrôler le fichier de certificat et relancer la sonde.' })
      }
    }
    for (const route of inventory.routes ?? []) {
      if (route.certificateCoverage === 'not_covered') {
        add({ id: `route-cert:${route.domain}`, severity: 'critical', serviceId: route.serviceId ?? 'swag', message: 'Certificat non couvrant pour une route.', detail: route.domain, recommendation: 'Vérifier le SAN du certificat et la configuration TLS de cette route.' })
      } else if (route.certificateCoverage === 'unknown') {
        add({ id: `route-cert:${route.domain}`, severity: 'warning', serviceId: route.serviceId ?? 'swag', message: 'Couverture TLS de la route inconnue.', detail: route.domain, recommendation: 'Confirmer manuellement le certificat réellement associé au bloc serveur.' })
      }
      if (route.dnsStatus === 'unresolved') {
        add({ id: `route-dns:${route.domain}`, severity: 'warning', serviceId: route.serviceId ?? 'swag', message: 'Le domaine de la route ne se résout pas via le résolveur de l’hôte Proxmox.', detail: route.domain, recommendation: 'Vérifier les enregistrements DNS et comparer le résolveur de l’hôte avec celui utilisé par les clients.' })
      } else if (route.dnsStatus === 'unknown') {
        add({ id: `route-dns:${route.domain}`, severity: 'info', serviceId: route.serviceId ?? 'swag', message: 'Résolution DNS de la route non vérifiée.', detail: route.domain, recommendation: 'Vérifier manuellement la résolution DNS depuis les réseaux clients et l’environnement SWAG.' })
      }
      if (!route.serviceId) {
        add({ id: `route-owner:${route.domain}`, severity: 'info', serviceId: 'swag', message: 'Route non attribuée à un service HIS.', detail: route.domain, recommendation: 'Identifier le fichier de site correspondant avant de modifier cette route.' })
      }
    }
  }

  const latestHistory = new Map<string, StatusHistoryObservation>()
  for (const observation of statusHistory) {
    const key = `${observation.serviceId}:${observation.guestId}`
    const previous = latestHistory.get(key)
    if (!previous || Date.parse(observation.observedAt) > Date.parse(previous.observedAt)) latestHistory.set(key, observation)
  }
  for (const observation of latestHistory.values()) {
    const currentJob = statusJobs[observation.serviceId]
    if (currentJob?.status === 'succeeded' && currentJob.result?.result.observedAt) continue
    const observedAt = Date.parse(observation.observedAt)
    const freshnessLimitMs = observation.serviceId === 'swag' ? 5 * 60_000 : 15 * 60_000
    if (Number.isFinite(observedAt) && now >= observedAt && now - observedAt > freshnessLimitMs) {
      add({
        id: `freshness:${observation.serviceId}:${observation.guestId}`,
        severity: 'warning',
        serviceId: observation.serviceId,
        message: 'Observation trop ancienne pour être considérée comme actuelle.',
        detail: observation.observedAt,
        recommendation: 'Relancer une sonde en lecture seule avant de décider d’une intervention.',
      })
    }
  }

  for (const [serviceId, error] of Object.entries(backupErrors)) {
    if (error) {
      add({ id: `backup-target:${serviceId}`, severity: 'warning', serviceId, message: 'Cible de sauvegarde exacte indisponible.', detail: error, recommendation: 'Actualiser les inventaires runtime et Proxmox avant de conclure sur la couverture.' })
    }
  }

  for (const [serviceId, targets] of Object.entries(backupResults)) {
    const policy = backupPolicies[serviceId] ?? { enabled: true, maxAgeDays: 7, minimumArchives: 2 }
    for (const target of targets) {
      if (target.error) {
        add({ id: `backup-error:${serviceId}:${target.key}`, severity: 'warning', serviceId, message: 'Consultation des archives indisponible.', detail: target.label, recommendation: 'Vérifier les droits Proxmox et le stockage de sauvegarde.' })
      } else if (target.backups.length === 0) {
        add({ id: `backup-empty:${serviceId}:${target.key}`, severity: 'warning', serviceId, message: 'Aucune archive Proxmox listée pour la cible.', detail: target.label, recommendation: 'Vérifier les jobs de sauvegarde, leur rétention et le stockage cible.' })
      } else {
        const timestamps = target.backups.map((archive) => archive.ctime).filter((value): value is number => Number.isFinite(value) && (value as number) > 0)
        if (timestamps.length !== target.backups.length) {
          add({ id: `backup-date-unknown:${serviceId}:${target.key}`, severity: 'info', serviceId, message: 'Date inconnue pour certaines archives.', detail: target.label, recommendation: 'Vérifier les métadonnées retournées par le stockage Proxmox avant d’évaluer la rétention.' })
        }
        if (timestamps.length) {
          const latest = Math.max(...timestamps)
          const ageDays = (now - latest * 1000) / 86_400_000
          if (policy.enabled && ageDays > policy.maxAgeDays) {
            add({ id: `backup-stale:${serviceId}:${target.key}`, severity: 'warning', serviceId, message: 'Dernière archive au-delà du délai configuré.', detail: target.label, recommendation: 'Vérifier le calendrier des jobs, les erreurs et la politique de rétention configurée.' })
          } else if (ageDays < 0) {
            add({ id: `backup-date-future:${serviceId}:${target.key}`, severity: 'info', serviceId, message: 'Date d’archive située dans le futur.', detail: target.label, recommendation: 'Vérifier l’horloge du serveur Proxmox et les métadonnées de l’archive.' })
          }
        }
        if (policy.enabled && target.backups.length < policy.minimumArchives) {
          add({ id: `backup-retention-thin:${serviceId}:${target.key}`, severity: 'info', serviceId, message: 'Nombre d’archives inférieur au minimum configuré.', detail: target.label, recommendation: 'Vérifier les jobs, la rétention configurée et les copies externes.' })
        }
      }
    }
  }

  return findings.sort((a, b) => severityRank[a.severity] - severityRank[b.severity] || a.id.localeCompare(b.id)).slice(0, 30)
}


export type HisOperatorProposal = {
  id: string
  priority: HisDiagnosticSeverity
  title: string
  summary: string
  findingIds: string[]
  reviewSteps: string[]
  reviewRequired: true
  executionAvailable: false
}

export function buildHisOperatorProposals(findings: HisOperatorFinding[]): HisOperatorProposal[] {
  return findings.slice(0, 8).map((finding) => {
    if (finding.id.startsWith('certificate:')) {
      return {
        id: `review:${finding.id}`, priority: finding.severity,
        title: 'Revue du certificat TLS',
        summary: 'Confirmer le certificat, son échéance et son association aux routes concernées.',
        findingIds: [finding.id],
        reviewSteps: ['Examiner les métadonnées et les SAN observés.', 'Vérifier le renouvellement ACME et ses journaux.', 'Confirmer manuellement les routes réellement servies par ce certificat.'],
        reviewRequired: true, executionAvailable: false,
      }
    }
    if (finding.id.startsWith('route-cert:') || finding.id.startsWith('route-owner:')) {
      return {
        id: `review:${finding.id}`, priority: finding.severity,
        title: 'Revue d’une route applicative',
        summary: 'Vérifier la correspondance entre le domaine, le certificat et le service propriétaire.',
        findingIds: [finding.id],
        reviewSteps: ['Identifier le fichier de site Nginx concerné.', 'Comparer le domaine avec les SAN du certificat observé.', 'Confirmer le service et la cible réseau avant toute proposition de changement.'],
        reviewRequired: true, executionAvailable: false,
      }
    }
    if (finding.id.startsWith('backup-')) {
      return {
        id: `review:${finding.id}`, priority: finding.severity,
        title: 'Revue de la couverture de sauvegarde',
        summary: 'Confirmer la cible Proxmox exacte et vérifier les archives disponibles et leur rétention.',
        findingIds: [finding.id],
        reviewSteps: ['Confirmer serverId, nœud, type et VMID de la cible.', 'Vérifier les droits de lecture et le stockage de sauvegarde.', 'Contrôler la politique de rétention et la cohérence applicative séparément.'],
        reviewRequired: true, executionAvailable: false,
      }
    }
    if (finding.id.startsWith('state:') || finding.id.startsWith('probe:') || finding.id.startsWith('freshness:')) {
      return {
        id: `review:${finding.id}`, priority: finding.severity,
        title: 'Revue de santé du service',
        summary: 'Établir si le problème vient du service, de ses dépendances ou de la sonde.',
        findingIds: [finding.id],
        reviewSteps: ['Relire la dernière observation et son horodatage.', 'Examiner les dépendances et journaux depuis les interfaces habituelles.', 'Relancer une sonde en lecture seule après vérification.'],
        reviewRequired: true, executionAvailable: false,
      }
    }
    return {
      id: `review:${finding.id}`, priority: finding.severity,
      title: 'Revue de configuration HIS',
      summary: finding.recommendation,
      findingIds: [finding.id],
      reviewSteps: ['Vérifier la source et la fraîcheur de l’observation.', 'Confirmer le périmètre concerné avec l’administrateur.', 'Documenter la décision avant toute modification.'],
      reviewRequired: true, executionAvailable: false,
    }
  })
}


export type HisOperatorChangePreview = {
  id: string
  findingId: string
  serviceId: string
  kind: 'dns-record-review' | 'tls-san-review' | 'route-owner-review'
  title: string
  evidence: string
  sourceJobId: string
  requiredInputs: string[]
  safetyGates: string[]
  executionAvailable: false
}

export function buildHisOperatorChangePreviews(findings: HisOperatorFinding[], sourceJobId: string): HisOperatorChangePreview[] {
  if (!/^[0-9a-f-]{36}$/i.test(sourceJobId)) return []
  const previews: HisOperatorChangePreview[] = []
  for (const finding of findings) {
    if (finding.id.startsWith('route-dns:') && finding.severity === 'warning') {
      previews.push({
        id: `change-preview:${finding.id}`,
        findingId: finding.id,
        serviceId: finding.serviceId,
        kind: 'dns-record-review',
        title: 'Préparer une revue d’enregistrement DNS',
        evidence: finding.detail ?? 'Le résolveur de l’hôte Proxmox ne retourne aucun résultat.',
        sourceJobId,
        requiredInputs: [
          'Nom DNS attendu et zone faisant autorité.',
          'Adresse ou cible attendue, fournie et confirmée par l’administrateur.',
          'Résultat de comparaison depuis le LAN, le WAN et le conteneur SWAG.',
        ],
        safetyGates: [
          'Confirmer le propriétaire de la zone DNS et le TTL actuel.',
          'Vérifier qu’aucun enregistrement concurrent ou split-horizon n’explique l’écart.',
          'Faire valider toute modification par un administrateur hors de ProxUI.',
        ],
        executionAvailable: false,
      })
    } else if (finding.id.startsWith('route-cert:')) {
      previews.push({
        id: `change-preview:${finding.id}`,
        findingId: finding.id,
        serviceId: finding.serviceId,
        kind: 'tls-san-review',
        title: 'Préparer une revue de couverture TLS',
        evidence: finding.detail ?? finding.message,
        sourceJobId,
        requiredInputs: [
          'Nom DNS exact présenté par les clients.',
          'SAN du certificat actuellement servi, vérifié depuis un client.',
          'État du renouvellement ACME et méthode de validation du domaine.',
        ],
        safetyGates: [
          'Confirmer le certificat actif et sa chaîne de confiance.',
          'Vérifier que le challenge ACME est joignable avant tout renouvellement.',
          'Ne jamais remplacer, supprimer ou recharger un certificat automatiquement.',
        ],
        executionAvailable: false,
      })
    } else if (finding.id.startsWith('route-owner:')) {
      previews.push({
        id: `change-preview:${finding.id}`,
        findingId: finding.id,
        serviceId: finding.serviceId,
        kind: 'route-owner-review',
        title: 'Préparer une revue de destination applicative',
        evidence: finding.detail ?? finding.message,
        sourceJobId,
        requiredInputs: [
          'Fichier de configuration de route identifié par l’administrateur.',
          'Service propriétaire confirmé dans le catalogue et l’inventaire runtime.',
          'Cible upstream attendue et vérifiée depuis le réseau SWAG.',
        ],
        safetyGates: [
          'Confirmer l’identité du service et l’upstream réel.',
          'Vérifier les dépendances et les règles d’accès avant toute modification.',
          'Exiger une approbation explicite et un plan de retour arrière documenté.',
        ],
        executionAvailable: false,
      })
    }
    if (previews.length >= 12) break
  }
  return previews
}

export type HisOperatorReviewSnapshot = Pick<HisOperatorFinding, 'severity' | 'serviceId' | 'message' | 'detail' | 'recommendation'> & {
  findingId: string
  reviewedAt: string
}

export function isHisOperatorFindingReviewed(
  finding: HisOperatorFinding,
  review?: HisOperatorReviewSnapshot,
): boolean {
  return Boolean(review
    && review.findingId === finding.id
    && review.severity === finding.severity
    && review.serviceId === finding.serviceId
    && review.message === finding.message
    && review.detail === finding.detail
    && review.recommendation === finding.recommendation)
}
