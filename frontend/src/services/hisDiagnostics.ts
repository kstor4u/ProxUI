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
      routeInventory?: {
        status: 'complete' | 'partial' | 'unavailable'
        routes?: Array<{ domain: string; serviceId: string | null; certificateCoverage: 'covered' | 'not_covered' | 'unknown' }>
        certificates: Array<{ name: string; expiresAt: string | null; state: 'valid' | 'expiring_soon' | 'expired' | 'unknown' }>
      }
    }
  }
}

type BackupTarget = { key: string; label: string; backups: unknown[]; error?: string }

const severityRank: Record<HisDiagnosticSeverity, number> = { critical: 0, warning: 1, info: 2 }

export function buildHisOperatorFindings(
  statusJobs: Record<string, StatusJob>,
  backupResults: Record<string, BackupTarget[]>,
  backupErrors: Record<string, string> = {},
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
      if (!route.serviceId) {
        add({ id: `route-owner:${route.domain}`, severity: 'info', serviceId: 'swag', message: 'Route non attribuée à un service HIS.', detail: route.domain, recommendation: 'Identifier le fichier de site correspondant avant de modifier cette route.' })
      }
    }
  }

  for (const [serviceId, error] of Object.entries(backupErrors)) {
    if (error) {
      add({ id: `backup-target:${serviceId}`, severity: 'warning', serviceId, message: 'Cible de sauvegarde exacte indisponible.', detail: error, recommendation: 'Actualiser les inventaires runtime et Proxmox avant de conclure sur la couverture.' })
    }
  }

  for (const [serviceId, targets] of Object.entries(backupResults)) {
    for (const target of targets) {
      if (target.error) {
        add({ id: `backup-error:${serviceId}:${target.key}`, severity: 'warning', serviceId, message: 'Consultation des archives indisponible.', detail: target.label, recommendation: 'Vérifier les droits Proxmox et le stockage de sauvegarde.' })
      } else if (target.backups.length === 0) {
        add({ id: `backup-empty:${serviceId}:${target.key}`, severity: 'warning', serviceId, message: 'Aucune archive Proxmox listée pour la cible.', detail: target.label, recommendation: 'Vérifier les jobs de sauvegarde, leur rétention et le stockage cible.' })
      }
    }
  }

  return findings.sort((a, b) => severityRank[a.severity] - severityRank[b.severity] || a.id.localeCompare(b.id)).slice(0, 30)
}
