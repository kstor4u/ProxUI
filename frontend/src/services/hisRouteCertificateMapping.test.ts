import { describe, expect, it } from 'vitest'
import { buildHisRouteCertificateMapping } from './hisRouteCertificateMapping'

const certificates = [
  { name: 'example-com', domains: ['example.com', '*.example.com'] },
  { name: 'other', domains: ['other.example.net'] },
]

describe('SWAG route certificate mapping', () => {
  it('matches exact and one-label wildcard SANs case-insensitively', () => {
    expect(buildHisRouteCertificateMapping({
      domain: 'APP.Example.com.', coverage: 'covered', inventoryStatus: 'complete', certificates,
    })).toMatchObject({ status: 'matched', certificates: [{ name: 'example-com' }] })
  })

  it('does not let a wildcard match the apex or multiple labels', () => {
    expect(buildHisRouteCertificateMapping({
      domain: 'example.com', coverage: 'covered', inventoryStatus: 'complete',
      certificates: [{ name: 'wild', domains: ['*.example.com'] }],
    }).status).toBe('inconsistent')
    expect(buildHisRouteCertificateMapping({
      domain: 'a.b.example.com', coverage: 'covered', inventoryStatus: 'complete',
      certificates: [{ name: 'wild', domains: ['*.example.com'] }],
    }).status).toBe('unknown')
  })

  it('keeps partial inventory and incomplete SAN evidence unknown', () => {
    expect(buildHisRouteCertificateMapping({
      domain: 'app.example.com', coverage: 'covered', inventoryStatus: 'partial', certificates,
    }).status).toBe('unknown')
    expect(buildHisRouteCertificateMapping({
      domain: 'app.example.com', coverage: 'covered', inventoryStatus: 'complete',
      certificates: [{ name: 'unknown-san' }],
    }).status).toBe('unknown')
  })

  it('distinguishes ambiguity and keeps non-matching bounded SAN evidence unknown', () => {
    expect(buildHisRouteCertificateMapping({
      domain: 'app.example.com', coverage: 'covered', inventoryStatus: 'complete',
      certificates: [{ name: 'a', domains: ['*.example.com'] }, { name: 'b', domains: ['app.example.com'] }],
    }).status).toBe('ambiguous')
    expect(buildHisRouteCertificateMapping({
      domain: 'app.example.com', coverage: 'covered', inventoryStatus: 'complete',
      certificates: [{ name: 'other', domains: ['other.example.net'] }],
    }).status).toBe('inconsistent')
  })

  it('preserves explicit non-covered and unknown route coverage', () => {
    expect(buildHisRouteCertificateMapping({
      domain: 'app.example.com', coverage: 'not_covered', inventoryStatus: 'complete', certificates,
    }).status).toBe('not-covered')
    expect(buildHisRouteCertificateMapping({
      domain: 'app.example.com', coverage: 'unknown', inventoryStatus: 'complete', certificates,
    }).status).toBe('unknown')
  })
})
