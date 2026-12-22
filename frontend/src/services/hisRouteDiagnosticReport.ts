import type { HisRouteConsistencyFinding } from './hisRouteConsistency'

export type HisRouteDiagnosticFreshness = 'fresh' | 'stale' | 'invalid'
export type HisRouteDiagnosticConclusion = 'aligned' | 'review_required' | 'inconsistent' | 'insufficient_evidence'
export type HisRouteDiagnosticEvidenceGap = 'dns-unknown' | 'guest-mapping-unknown' | 'guest-mapping-ambiguous' | 'guest-mapping-unassigned' | 'certificate-coverage-unknown' | 'certificate-mapping-unknown' | 'certificate-mapping-ambiguous' | 'proxmox-inventory-partial' | 'proxmox-inventory-unavailable' | 'certificate-inventory-partial' | 'certificate-inventory-unavailable'
export type HisRouteDiagnosticEvidence = {
  dns: 'resolved' | 'unresolved' | 'unknown'
  guestMapping: 'matched' | 'ambiguous' | 'absent' | 'unknown' | 'unassigned'
  certificateCoverage: 'covered' | 'not_covered' | 'unknown'
  certificateMapping: 'matched' | 'ambiguous' | 'not-covered' | 'unknown'
  proxmoxInventory: 'complete' | 'partial' | 'unavailable'
  certificateInventory: 'complete' | 'partial' | 'unavailable'
}

export type HisRouteDiagnosticReportInput = {
  domain: string
  observedAt: string
  generatedAt?: string
  nowMs: number
  maxAgeMs: number
  sourceJobId?: string
  inventorySnapshotDigest?: string
  findings: HisRouteConsistencyFinding[]
  evidence: HisRouteDiagnosticEvidence
  evidenceLimits?: string[]
}

export type HisRouteDiagnosticReport = {
  domain: string
  observedAt: string
  generatedAt: string
  freshness: HisRouteDiagnosticFreshness
  ageMs: number | null
  maxAgeMs: number
  conclusion: HisRouteDiagnosticConclusion
  sourceJobId?: string
  inventorySnapshotDigest?: string
  findings: HisRouteConsistencyFinding[]
  evidence: HisRouteDiagnosticEvidence
  evidenceGaps: HisRouteDiagnosticEvidenceGap[]
  evidenceLimits: string[]
}

export function findHisRouteDiagnosticEvidenceGaps(evidence: HisRouteDiagnosticEvidence): HisRouteDiagnosticEvidenceGap[] {
  const gaps: HisRouteDiagnosticEvidenceGap[] = []
  if (evidence.dns === 'unknown') gaps.push('dns-unknown')
  if (evidence.guestMapping === 'unknown') gaps.push('guest-mapping-unknown')
  else if (evidence.guestMapping === 'ambiguous') gaps.push('guest-mapping-ambiguous')
  else if (evidence.guestMapping === 'unassigned') gaps.push('guest-mapping-unassigned')
  if (evidence.certificateCoverage === 'unknown') gaps.push('certificate-coverage-unknown')
  if (evidence.certificateMapping === 'unknown') gaps.push('certificate-mapping-unknown')
  else if (evidence.certificateMapping === 'ambiguous') gaps.push('certificate-mapping-ambiguous')
  if (evidence.proxmoxInventory === 'partial') gaps.push('proxmox-inventory-partial')
  else if (evidence.proxmoxInventory === 'unavailable') gaps.push('proxmox-inventory-unavailable')
  if (evidence.certificateInventory === 'partial') gaps.push('certificate-inventory-partial')
  else if (evidence.certificateInventory === 'unavailable') gaps.push('certificate-inventory-unavailable')
  return gaps
}

/** Builds a deterministic report. Freshness thresholds are supplied by the caller, never guessed here. */
export function buildHisRouteDiagnosticReport(input: HisRouteDiagnosticReportInput): HisRouteDiagnosticReport {
  if (!Number.isFinite(input.maxAgeMs) || input.maxAgeMs <= 0) {
    throw new RangeError('maxAgeMs must be a positive finite number')
  }
  if (!Number.isFinite(input.nowMs)) throw new RangeError('nowMs must be finite')
  const observed = Date.parse(input.observedAt)
  const generatedAt = input.generatedAt ?? new Date(input.nowMs).toISOString()
  const generated = Date.parse(generatedAt)
  const validObserved = Number.isFinite(observed)
  const validGenerated = Number.isFinite(generated)
  const ageMs = validObserved ? input.nowMs - observed : null
  const freshness: HisRouteDiagnosticFreshness = !validObserved || !validGenerated || ageMs! < 0
    ? 'invalid'
    : ageMs! > input.maxAgeMs ? 'stale' : 'fresh'

  const evidenceGaps = findHisRouteDiagnosticEvidenceGaps(input.evidence)
  let conclusion: HisRouteDiagnosticConclusion = 'insufficient_evidence'
  if (freshness === 'fresh') {
    if (input.findings.some((finding) => finding.severity === 'error')) conclusion = 'inconsistent'
    else if (input.findings.some((finding) => finding.severity === 'warning')) conclusion = 'review_required'
    else if (input.findings.length === 0 && evidenceGaps.length === 0) conclusion = 'aligned'
  }

  return {
    domain: input.domain,
    observedAt: input.observedAt,
    generatedAt: validGenerated ? new Date(generated).toISOString() : generatedAt,
    freshness,
    ageMs,
    maxAgeMs: input.maxAgeMs,
    conclusion,
    ...(input.sourceJobId ? { sourceJobId: input.sourceJobId } : {}),
    ...(input.inventorySnapshotDigest ? { inventorySnapshotDigest: input.inventorySnapshotDigest } : {}),
    findings: input.findings.map((finding) => ({ ...finding })),
    evidence: { ...input.evidence },
    evidenceGaps,
    evidenceLimits: [...(input.evidenceLimits ?? [])],
  }
}

function markdownCell(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
}

const conclusionLabels: Record<HisRouteDiagnosticConclusion, string> = {
  aligned: 'Alignée',
  review_required: 'Revue requise',
  inconsistent: 'Incohérence prouvée',
  insufficient_evidence: 'Preuves insuffisantes',
}

/** Exports a review artifact only; it does not create or execute a remediation plan. */
export function buildHisRouteDiagnosticMarkdown(report: HisRouteDiagnosticReport): string {
  const lines = [
    '# Dossier de diagnostic de route SWAG',
    '',
    `- Domaine : ${markdownCell(report.domain)}`,
    `- Conclusion : ${conclusionLabels[report.conclusion]}`,
    `- Fraîcheur : ${report.freshness}`,
    `- Observation : ${markdownCell(report.observedAt)}`,
    `- Génération : ${markdownCell(report.generatedAt)}`,
    `- Âge : ${report.ageMs === null ? 'inconnu' : `${report.ageMs} ms`}`,
    `- Seuil appliqué : ${report.maxAgeMs} ms`,
    ...(report.sourceJobId ? [`- Sonde source : ${markdownCell(report.sourceJobId)}`] : []),
    ...(report.inventorySnapshotDigest ? [`- Empreinte inventaire : ${markdownCell(report.inventorySnapshotDigest)}`] : []),
    '',
    '## État des preuves',
    '',
    '| Source | État observé |',
    '| --- | --- |',
    `| DNS | ${report.evidence.dns} |`,
    `| Rapprochement invité | ${report.evidence.guestMapping} |`,
    `| Couverture certificat | ${report.evidence.certificateCoverage} |`,
    `| Association certificat | ${report.evidence.certificateMapping} |`,
    `| Inventaire Proxmox | ${report.evidence.proxmoxInventory} |`,
    `| Inventaire certificats | ${report.evidence.certificateInventory} |`,
    '',
    '## Preuves manquantes ou à confirmer',
    '',
    ...(report.evidenceGaps.length ? report.evidenceGaps.map((gap) => `- ${gap}`) : ['- Aucune lacune détectée dans les états fournis.']),
    '',
    '## Constats',
    '',
    '| Sévérité | Code | Domaine |',
    '| --- | --- | --- |',
    ...(report.findings.length
      ? report.findings.map((finding) => `| ${finding.severity} | ${markdownCell(finding.code)} | ${markdownCell(finding.domain)} |`)
      : ['| — | Aucun constat signalé | — |']),
    '',
    '## Limites des preuves',
    '',
    ...(report.evidenceLimits.length ? report.evidenceLimits.map((limit) => `- ${markdownCell(limit)}`) : ['- Aucune limite supplémentaire fournie.']),
    '',
    '> Ce dossier décrit uniquement les observations disponibles à la date indiquée. Une preuve inconnue, partielle ou périmée ne démontre pas une incohérence. Aucune modification DNS, TLS, Nginx ou Proxmox n’est effectuée.',
    '',
  ]
  return lines.join('\n')
}

/** Stable, versioned machine-readable export of the exact reviewed report. */
export function buildHisRouteDiagnosticJson(report: HisRouteDiagnosticReport): string {
  return JSON.stringify({ schemaVersion: 1, report }, null, 2)
}
