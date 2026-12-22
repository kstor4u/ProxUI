import { describe, expect, it } from 'vitest'
import { buildHisOperatorChangePreviews, buildHisOperatorFindings, buildHisOperatorProposals, isHisOperatorFindingReviewed } from './hisDiagnostics'

describe('HIS operator diagnostics', () => {
  it('creates non-executable DNS, TLS and route-owner correction previews with explicit safety gates', () => {
    const previews = buildHisOperatorChangePreviews([
      { id: 'route-dns:missing.example.com', severity: 'warning', serviceId: 'swag', message: 'DNS unresolved', detail: 'missing.example.com', recommendation: 'Review DNS.' },
      { id: 'route-cert:app.example.com', severity: 'critical', serviceId: 'swag', message: 'TLS SAN mismatch', detail: 'app.example.com', recommendation: 'Review certificate.' },
      { id: 'route-owner:orphan.example.com', severity: 'warning', serviceId: 'swag', message: 'Unknown owner', detail: 'orphan.example.com', recommendation: 'Review owner.' },
      { id: 'route-dns:unknown.example.com', severity: 'info', serviceId: 'swag', message: 'DNS unknown', recommendation: 'No DNS conclusion.' },
    ], '11111111-1111-4111-8111-111111111111')
    expect(previews.map((preview) => preview.kind)).toEqual(['dns-record-review', 'tls-san-review', 'route-owner-review'])
    expect(previews.every((preview) => preview.executionAvailable === false)).toBe(true)
    expect(previews.every((preview) => preview.sourceJobId === '11111111-1111-4111-8111-111111111111')).toBe(true)
    expect(buildHisOperatorChangePreviews([{ id: 'route-dns:x.example.com', severity: 'warning', serviceId: 'swag', message: 'DNS', recommendation: 'Review.' }], '')).toEqual([])
    expect(previews[0].requiredInputs).toContain('Adresse ou cible attendue, fournie et confirmée par l’administrateur.')
    expect(previews[0].safetyGates).toContain('Faire valider toute modification par un administrateur hors de ProxUI.')
    expect(previews[1].safetyGates).toContain('Ne jamais remplacer, supprimer ou recharger un certificat automatiquement.')
    expect(previews[2].safetyGates).toContain('Exiger une approbation explicite et un plan de retour arrière documenté.')
  })

  it('flags expired certificates and routes not covered by the observed SAN', () => {
    const findings = buildHisOperatorFindings({
      swag: {
        status: 'succeeded',
        result: { result: {
          state: 'running',
          routeInventory: {
            status: 'complete',
            certificates: [{ name: 'example.com', expiresAt: '2026-01-01T00:00:00+00:00', state: 'expired' }],
            routes: [{ domain: 'app.example.com', serviceId: 'docker', certificateCoverage: 'not_covered', dnsStatus: 'resolved' }],
          },
        } },
      },
    }, {})
    expect(findings.map((finding) => finding.severity)).toEqual(['critical', 'critical'])
    expect(findings.some((finding) => finding.id === 'certificate:example.com')).toBe(true)
    expect(findings.some((finding) => finding.id === 'route-cert:app.example.com')).toBe(true)
  })

  it('flags unresolved DNS through the host resolver without claiming client-side DNS failure', () => {
    const findings = buildHisOperatorFindings({
      swag: { status: 'succeeded', result: { result: {
        state: 'running',
        routeInventory: {
          status: 'partial',
          certificates: [],
          routes: [
            { domain: 'missing.example.com', serviceId: 'docker', certificateCoverage: 'covered', dnsStatus: 'unresolved' },
            { domain: 'uncertain.example.com', serviceId: null, certificateCoverage: 'unknown', dnsStatus: 'unknown' },
          ],
        },
      } } },
    }, {})
    expect(findings.find((finding) => finding.id === 'route-dns:missing.example.com')?.severity).toBe('warning')
    expect(findings.find((finding) => finding.id === 'route-dns:uncertain.example.com')?.severity).toBe('info')
  })

  it('keeps unknown certificate coverage as a warning rather than a false positive', () => {
    const findings = buildHisOperatorFindings({
      swag: {
        status: 'succeeded',
        result: { result: {
          state: 'running',
          routeInventory: {
            status: 'partial',
            certificates: [{ name: 'default', expiresAt: null, state: 'unknown' }],
            routes: [{ domain: '*.example.com', serviceId: null, certificateCoverage: 'unknown', dnsStatus: 'unknown' }],
          },
        } },
      },
    }, {})
    expect(findings.find((finding) => finding.id === 'route-cert:*.example.com')?.severity).toBe('warning')
    expect(findings.find((finding) => finding.id === 'route-owner:*.example.com')?.severity).toBe('info')
  })

  it('warns when an exact guest has no Proxmox archive or its archive lookup failed', () => {
    const findings = buildHisOperatorFindings({}, {
      docker: [
        { key: 'server|node|qemu|103', label: 'Docker · node · VM 103', backups: [] },
        { key: 'server|node|qemu|104', label: 'Files · node · VM 104', backups: [], error: 'forbidden' },
      ],
    })
    expect(findings).toHaveLength(2)
    expect(findings.every((finding) => finding.severity === 'warning')).toBe(true)
  })

  it('reports unresolved backup targets without claiming that no backup exists', () => {
    const findings = buildHisOperatorFindings({}, {}, {
      webapps: 'Aucun invité cible exact disponible dans les inventaires.',
    })
    expect(findings).toHaveLength(1)
    expect(findings[0].id).toBe('backup-target:webapps')
    expect(findings[0].severity).toBe('warning')
  })

  it('flags stale backups and shallow retention using Proxmox archive timestamps', () => {
    const now = Date.parse('2026-12-22T01:00:00.000Z')
    const findings = buildHisOperatorFindings({}, {
      docker: [
        { key: 'fresh', label: 'Docker VM 103', backups: [
          { volid: 'backup/fresh', ctime: Math.floor((now - 2 * 86_400_000) / 1000), size: 100 },
          { volid: 'backup/older', ctime: Math.floor((now - 4 * 86_400_000) / 1000), size: 100 },
        ] },
        { key: 'stale', label: 'Files VM 104', backups: [
          { volid: 'backup/stale', ctime: Math.floor((now - 12 * 86_400_000) / 1000), size: 100 },
        ] },
      ],
    }, {}, now)
    expect(findings.map((finding) => finding.id)).toContain('backup-stale:docker:stale')
    expect(findings.map((finding) => finding.id)).toContain('backup-retention-thin:docker:stale')
    expect(findings.map((finding) => finding.id)).not.toContain('backup-stale:docker:fresh')
    expect(findings.map((finding) => finding.id)).not.toContain('backup-retention-thin:docker:fresh')
  })

  it('uses the owner-configured age and archive-count policy and supports disabling it', () => {
    const now = Date.parse('2026-12-22T01:00:00.000Z')
    const results = {
      docker: [{ key: 'target', label: 'Docker VM 103', backups: [
        { volid: 'backup/one', ctime: Math.floor((now - 4 * 86_400_000) / 1000) },
        { volid: 'backup/two', ctime: Math.floor((now - 5 * 86_400_000) / 1000) },
      ] }],
    }
    const strict = buildHisOperatorFindings({}, results, {}, now, [], {
      docker: { enabled: true, maxAgeDays: 2, minimumArchives: 3 },
    })
    expect(strict.map((finding) => finding.id)).toContain('backup-stale:docker:target')
    expect(strict.map((finding) => finding.id)).toContain('backup-retention-thin:docker:target')
    const disabled = buildHisOperatorFindings({}, results, {}, now, [], {
      docker: { enabled: false, maxAgeDays: 1, minimumArchives: 20 },
    })
    expect(disabled.some((finding) => finding.id.startsWith('backup-stale:'))).toBe(false)
    expect(disabled.some((finding) => finding.id.startsWith('backup-retention-thin:'))).toBe(false)
  })

  it('does not interpret missing or future archive timestamps as a fresh backup', () => {
    const now = Date.parse('2026-12-22T01:00:00.000Z')
    const findings = buildHisOperatorFindings({}, {
      swag: [
        { key: 'unknown', label: 'SWAG CT 101', backups: [{ volid: 'backup/no-date' }] },
        { key: 'future', label: 'SWAG CT 101', backups: [{ volid: 'backup/future', ctime: Math.floor((now + 86_400_000) / 1000) }] },
      ],
    }, {}, now)
    expect(findings.some((finding) => finding.id === 'backup-date-unknown:swag:unknown')).toBe(true)
    expect(findings.some((finding) => finding.id === 'backup-date-future:swag:future')).toBe(true)
    expect(findings.some((finding) => finding.id === 'backup-stale:swag:future')).toBe(false)
  })

  it('considers a finding reviewed only while its snapshot is unchanged', () => {
    const finding = {
      id: 'certificate:example.com',
      severity: 'critical' as const,
      serviceId: 'swag',
      message: 'Certificat expiré.',
      detail: 'example.com',
      recommendation: 'Contrôler le renouvellement ACME.',
    }
    const review = {
      findingId: finding.id,
      severity: finding.severity,
      serviceId: finding.serviceId,
      message: finding.message,
      detail: finding.detail,
      recommendation: finding.recommendation,
      reviewedAt: '2026-12-22T00:00:00.000Z',
    }
    expect(isHisOperatorFindingReviewed(finding, review)).toBe(true)
    expect(isHisOperatorFindingReviewed({ ...finding, severity: 'warning' }, review)).toBe(false)
    expect(isHisOperatorFindingReviewed({ ...finding, detail: 'new-certificate.pem' }, review)).toBe(false)
    expect(isHisOperatorFindingReviewed(finding)).toBe(false)
  })

  it('flags stale observations using a shorter freshness window for SWAG', () => {
    const now = Date.parse('2026-12-22T01:00:00.000Z')
    const findings = buildHisOperatorFindings({
      swag: { status: 'succeeded', result: { result: { state: 'running', observedAt: '2026-12-22T00:50:00.000Z' } } },
      docker: { status: 'succeeded', result: { result: { state: 'running', observedAt: '2026-12-22T00:30:00.000Z' } } },
      monitor: { status: 'succeeded', result: { result: { state: 'running', observedAt: '2026-12-22T00:55:00.000Z' } } },
    }, {}, {}, now)
    expect(findings.map((finding) => finding.id)).toEqual(['freshness:docker', 'freshness:swag'])
    expect(findings.every((finding) => finding.severity === 'warning')).toBe(true)
    const proposals = buildHisOperatorProposals(findings)
    expect(proposals.every((proposal) => proposal.title === 'Revue de santé du service')).toBe(true)
  })

  it('keeps stale observation warnings after reload using the latest history per guest', () => {
    const now = Date.parse('2026-12-22T01:00:00.000Z')
    const findings = buildHisOperatorFindings({}, {}, {}, now, [
      { serviceId: 'swag', guestId: 101, state: 'running', observedAt: '2026-12-22T00:40:00.000Z' },
      { serviceId: 'swag', guestId: 101, state: 'running', observedAt: '2026-12-22T00:58:00.000Z' },
      { serviceId: 'docker', guestId: 103, state: 'running', observedAt: '2026-12-22T00:30:00.000Z' },
    ])
    expect(findings.map((finding) => finding.id)).toEqual(['freshness:docker:103'])
  })

  it('turns findings into bounded review-only proposals with no execution capability', () => {
    const findings = buildHisOperatorFindings({
      swag: { status: 'succeeded', result: { result: {
        state: 'running',
        routeInventory: {
          status: 'complete',
          certificates: [{ name: 'example.com', expiresAt: null, state: 'expired' }],
          routes: [{ domain: 'app.example.com', serviceId: 'docker', certificateCoverage: 'not_covered', dnsStatus: 'resolved' }],
        },
      } } },
    }, {
      docker: [{ key: 'server|node|qemu|103', label: 'Docker VM 103', backups: [] }],
    })
    const proposals = buildHisOperatorProposals(findings)
    expect(proposals.length).toBeLessThanOrEqual(8)
    expect(proposals.length).toBeGreaterThan(0)
    expect(proposals.every((proposal) => proposal.reviewRequired && !proposal.executionAvailable)).toBe(true)
    expect(proposals.some((proposal) => proposal.title === 'Revue du certificat TLS')).toBe(true)
    expect(proposals.some((proposal) => proposal.title === 'Revue d’une route applicative')).toBe(true)
    expect(proposals.some((proposal) => proposal.title === 'Revue de la couverture de sauvegarde')).toBe(true)
    expect(proposals.every((proposal) => proposal.findingIds.length === 1 && proposal.reviewSteps.length >= 2)).toBe(true)
  })

  it('sorts findings by severity and caps noisy diagnostic output', () => {
    const statusJobs = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [
      `service-${index}`,
      { status: 'succeeded', result: { result: { state: 'stopped' } } },
    ]))
    const findings = buildHisOperatorFindings(statusJobs, {})
    expect(findings).toHaveLength(30)
    expect(findings.every((finding) => finding.severity === 'critical')).toBe(true)
  })
})
