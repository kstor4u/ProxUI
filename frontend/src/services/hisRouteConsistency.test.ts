import { describe, expect, it } from 'vitest'
import { buildHisRouteConsistencyFindings } from './hisRouteConsistency'

const base = {
  domain: 'app.example.com',
  serviceId: 'docker',
  dnsStatus: 'resolved' as const,
  guestMappingStatus: 'matched' as const,
  certificateCoverage: 'covered' as const,
  certificateMappingStatus: 'matched' as const,
}

describe('SWAG route consistency findings', () => {
  it('returns no findings for a fully aligned route', () => {
    expect(buildHisRouteConsistencyFindings(base)).toEqual([])
  })

  it('reports DNS, guest and TLS failures without mutating input', () => {
    const input = {
      ...base,
      dnsStatus: 'unresolved' as const,
      guestMappingStatus: 'absent' as const,
      certificateCoverage: 'not_covered' as const,
      certificateMappingStatus: 'not-covered' as const,
    }
    expect(buildHisRouteConsistencyFindings(input).map(({ code, severity }) => [code, severity])).toEqual([
      ['dns-unresolved', 'error'],
      ['guest-absent', 'error'],
      ['tls-not-covered', 'error'],
    ])
    expect(input.domain).toBe('app.example.com')
  })

  it('distinguishes unassigned and ambiguous route ownership', () => {
    expect(buildHisRouteConsistencyFindings({ ...base, serviceId: null, guestMappingStatus: 'unassigned' }).map(x => x.code))
      .toEqual(['route-unassigned'])
    expect(buildHisRouteConsistencyFindings({ ...base, guestMappingStatus: 'ambiguous' }).map(x => x.code))
      .toEqual(['guest-ambiguous'])
  })

  it('keeps incomplete evidence informational instead of reporting failures', () => {
    expect(buildHisRouteConsistencyFindings({
      ...base, dnsStatus: 'unknown', guestMappingStatus: 'unknown',
      certificateCoverage: 'unknown', certificateMappingStatus: 'unknown',
    }).map(({ code, severity }) => [code, severity])).toEqual([
      ['dns-unknown', 'info'],
      ['guest-unknown', 'info'],
      ['tls-unknown', 'info'],
    ])
  })

  it('reports ambiguous TLS associations as review warnings', () => {
    expect(buildHisRouteConsistencyFindings({ ...base, certificateMappingStatus: 'ambiguous' }))
      .toMatchObject([{ code: 'tls-certificate-ambiguous', severity: 'warning' }])
  })
})
