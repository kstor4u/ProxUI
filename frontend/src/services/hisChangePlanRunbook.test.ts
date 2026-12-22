import { describe, expect, it } from 'vitest'
import { buildHisOperatorChangePlanRunbook } from './hisChangePlanRunbook'

describe('HIS operator change plan runbook', () => {
  it('exports the exact proposal, digest, safety checks and rollback without execution commands', () => {
    const runbook = buildHisOperatorChangePlanRunbook({
      previewId: 'change-preview:route-dns:app.example.com',
      findingId: 'route-dns:app.example.com',
      serviceId: 'swag',
      kind: 'dns-record-review',
      planDigest: 'a'.repeat(64),
      sourceJobId: '11111111-1111-4111-8111-111111111111',
      routeSnapshotDigest: 'c'.repeat(64),
      sourceObservedAt: '2026-12-22T08:00:00.000Z',
      sourceReviewedAt: '2026-12-22T08:01:00.000Z',
      proposal: { recordName: 'app.example.com', recordType: 'A', targetValue: '192.0.2.10', ttlSeconds: 300 },
      preconditions: ['Vérifier la zone autoritaire.'],
      impacts: ['La propagation DNS peut être différée.'],
      rollback: 'Restaurer la valeur précédente documentée.',
      status: 'approved-for-manual-review',
      executionAvailable: false,
      expiresAt: '2026-12-29T00:00:00.000Z',
    })
    expect(runbook).toContain('a'.repeat(64))
    expect(runbook).toContain('11111111-1111-4111-8111-111111111111')
    expect(runbook).toContain('c'.repeat(64))
    expect(runbook).toContain('Observation source enregistrée le : 2026-12-22T08:00:00.000Z')
    expect(runbook).toContain('Revue administrateur enregistrée le : 2026-12-22T08:01:00.000Z')
    expect(runbook).toContain('192.0.2.10')
    expect(runbook).toContain('Vérifier la zone autoritaire.')
    expect(runbook).toContain('Restaurer la valeur précédente documentée.')
    expect(runbook).toContain('Exécution disponible : non')
    expect(runbook).not.toContain('curl ')
    expect(runbook).not.toContain('ssh ')
    const staleRunbook = buildHisOperatorChangePlanRunbook({
      previewId: 'stale-preview', findingId: 'f', serviceId: 'swag', kind: 'dns-record-review',
      planDigest: 'e'.repeat(64), staleReason: 'snapshot-changed', staleAt: '2026-12-22T08:30:00.000Z', sourceJobId: '33333333-3333-4333-8333-333333333333', routeSnapshotDigest: 'f'.repeat(64),
      proposal: {}, preconditions: [], impacts: [], rollback: 'Rollback', status: 'stale', executionAvailable: false,
      expiresAt: '2026-12-29T00:00:00.000Z',
    })
    expect(staleRunbook).toContain('Motif d’invalidation : empreinte SWAG différente de celle de la revue')
    expect(staleRunbook).toContain('Date d’invalidation : 2026-12-22T08:30:00.000Z')
    const superseded = buildHisOperatorChangePlanRunbook({
      previewId: 'p', findingId: 'f', serviceId: 'swag', kind: 'dns-record-review', planDigest: '1'.repeat(64),
      sourceJobId: '44444444-4444-4444-8444-444444444444', routeSnapshotDigest: '2'.repeat(64),
      staleReason: 'observation-superseded', proposal: {}, preconditions: [], impacts: [], rollback: 'Rollback',
      status: 'stale', executionAvailable: false, expiresAt: '2026-12-29T00:00:00.000Z',
    })
    expect(superseded).toContain('une nouvelle sonde SWAG est arrivée après la revue')
  })

  it('escapes newlines and markdown table separators from proposal values', () => {
    const runbook = buildHisOperatorChangePlanRunbook({
      previewId: 'p', findingId: 'f', serviceId: 'swag', kind: 'route-owner-review',
      planDigest: 'b'.repeat(64), sourceJobId: '22222222-2222-4222-8222-222222222222', routeSnapshotDigest: 'd'.repeat(64), proposal: { upstreamHost: 'host.example.com|Injected\ntext' },
      preconditions: [], impacts: [], rollback: 'Rollback', status: 'draft',
      executionAvailable: false, expiresAt: '2026-12-29T00:00:00.000Z',
    })
    expect(runbook).toContain('host.example.com\\|Injected text')
    expect(runbook).not.toContain('\ntext')
  })
})
