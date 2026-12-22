import { describe, expect, it } from 'vitest'
import { buildHisRouteDiagnosticJson, buildHisRouteDiagnosticMarkdown, buildHisRouteDiagnosticReport, findHisRouteDiagnosticEvidenceGaps } from './hisRouteDiagnosticReport'

const finding = { code: 'dns-unresolved' as const, severity: 'error' as const, domain: 'app.example.com' }
const base = {
  domain: 'app.example.com',
  observedAt: '2026-12-22T11:00:00.000Z',
  nowMs: Date.parse('2026-12-22T11:01:00.000Z'),
  maxAgeMs: 5 * 60_000,
  findings: [] as typeof finding[],
  evidence: { dns: 'resolved' as const, guestMapping: 'matched' as const, certificateCoverage: 'covered' as const, certificateMapping: 'matched' as const, proxmoxInventory: 'complete' as const, certificateInventory: 'complete' as const },
}

describe('SWAG route diagnostic report', () => {
  it('marks a fresh route without findings as aligned', () => {
    expect(buildHisRouteDiagnosticReport(base)).toMatchObject({ freshness: 'fresh', conclusion: 'aligned', ageMs: 60_000 })
  })

  it('distinguishes proven errors from review warnings', () => {
    expect(buildHisRouteDiagnosticReport({ ...base, findings: [finding] }).conclusion).toBe('inconsistent')
    expect(buildHisRouteDiagnosticReport({ ...base, findings: [{ ...finding, code: 'guest-ambiguous', severity: 'warning' }] }).conclusion).toBe('review_required')
  })

  it('never promotes stale, future or invalid observations to a conclusion', () => {
    expect(buildHisRouteDiagnosticReport({ ...base, nowMs: base.nowMs + 6 * 60_000, findings: [finding] }).conclusion).toBe('insufficient_evidence')
    expect(buildHisRouteDiagnosticReport({ ...base, observedAt: '2026-12-22T12:00:00.000Z', findings: [finding] }).freshness).toBe('invalid')
    expect(buildHisRouteDiagnosticReport({ ...base, observedAt: 'invalid' }).conclusion).toBe('insufficient_evidence')
  })

  it('preserves partial and unknown evidence instead of inferring success', () => {
    const report = buildHisRouteDiagnosticReport({ ...base, evidence: { ...base.evidence, dns: 'unknown', guestMapping: 'unknown', proxmoxInventory: 'partial' }, findings: [{ ...finding, code: 'dns-unknown', severity: 'info' }] })
    expect(report.conclusion).toBe('insufficient_evidence')
    expect(report.evidence).toMatchObject({ dns: 'unknown', guestMapping: 'unknown', proxmoxInventory: 'partial' })
    expect(buildHisRouteDiagnosticMarkdown(report)).toContain('| Rapprochement invité | unknown |')
  })

  it('does not call an evidence-incomplete route aligned when no finding was emitted', () => {
    const evidence = { ...base.evidence, dns: 'unknown' as const, proxmoxInventory: 'partial' as const, certificateInventory: 'unavailable' as const }
    const report = buildHisRouteDiagnosticReport({ ...base, evidence })
    expect(report.conclusion).toBe('insufficient_evidence')
    expect(report.evidenceGaps).toEqual(['dns-unknown', 'proxmox-inventory-partial', 'certificate-inventory-unavailable'])
    expect(buildHisRouteDiagnosticMarkdown(report)).toContain('Preuves manquantes ou à confirmer')
  })

  it('reports ambiguous and unassigned mappings as review gaps', () => {
    expect(findHisRouteDiagnosticEvidenceGaps({ ...base.evidence, guestMapping: 'ambiguous', certificateMapping: 'ambiguous' })).toEqual(['guest-mapping-ambiguous', 'certificate-mapping-ambiguous'])
    expect(findHisRouteDiagnosticEvidenceGaps({ ...base.evidence, guestMapping: 'unassigned' })).toContain('guest-mapping-unassigned')
  })

  it('exports a versioned JSON document that round-trips the complete report', () => {
    const report = buildHisRouteDiagnosticReport({ ...base, evidence: { ...base.evidence, dns: 'unknown', proxmoxInventory: 'partial' } })
    const json = buildHisRouteDiagnosticJson(report)
    expect(JSON.parse(json)).toEqual({ schemaVersion: 1, report })
    expect(json).toContain('"schemaVersion": 1')
    expect(JSON.parse(json).report.evidenceGaps).toContain('dns-unknown')
  })

  it('requires an explicit positive freshness threshold', () => {
    expect(() => buildHisRouteDiagnosticReport({ ...base, maxAgeMs: 0 })).toThrow(RangeError)
  })

  it('exports provenance and escapes Markdown table/control injection', () => {
    const report = buildHisRouteDiagnosticReport({
      ...base,
      domain: 'app|evil.example.com\n<script>',
      sourceJobId: 'job-123',
      inventorySnapshotDigest: 'sha256:abc',
      evidenceLimits: ['partial|inventory\n<script>alert(1)</script>'],
    })
    const markdown = buildHisRouteDiagnosticMarkdown(report)
    expect(markdown).toContain('app\\|evil.example.com &lt;script&gt;')
    expect(markdown).toContain('partial\\|inventory &lt;script&gt;alert(1)&lt;/script&gt;')
    expect(markdown).toContain('Sonde source : job-123')
    expect(markdown).toContain('Empreinte inventaire : sha256:abc')
    expect(markdown).toContain('| DNS | resolved |')
    expect(markdown).toContain('| Inventaire Proxmox | complete |')
  })
})
