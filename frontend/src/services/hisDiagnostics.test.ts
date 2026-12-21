import { describe, expect, it } from 'vitest'
import { buildHisOperatorFindings } from './hisDiagnostics'

describe('HIS operator diagnostics', () => {
  it('flags expired certificates and routes not covered by the observed SAN', () => {
    const findings = buildHisOperatorFindings({
      swag: {
        status: 'succeeded',
        result: { result: {
          state: 'running',
          routeInventory: {
            status: 'complete',
            certificates: [{ name: 'example.com', expiresAt: '2026-01-01T00:00:00+00:00', state: 'expired' }],
            routes: [{ domain: 'app.example.com', serviceId: 'docker', certificateCoverage: 'not_covered' }],
          },
        } },
      },
    }, {})
    expect(findings.map((finding) => finding.severity)).toEqual(['critical', 'critical'])
    expect(findings.some((finding) => finding.id === 'certificate:example.com')).toBe(true)
    expect(findings.some((finding) => finding.id === 'route-cert:app.example.com')).toBe(true)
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
            routes: [{ domain: '*.example.com', serviceId: null, certificateCoverage: 'unknown' }],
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
