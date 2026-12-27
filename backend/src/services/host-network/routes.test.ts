import { describe, expect, it } from 'vitest'
import { parseHostProtectedRoutes } from './routes.js'

describe('host protected route snapshot validation', () => {
  const snapshot = {
    apiVersion: 1 as const,
    available: true,
    partial: false,
    observedAt: '2026-01-01T00:00:00.000Z',
    protectedRoutes: ['10.10.10.0/24', '10.10.10.1/32', '2001:db8:1::/64'],
  }

  it('accepts a complete bounded IPv4/IPv6 route snapshot', () => {
    expect(parseHostProtectedRoutes(snapshot)).toEqual(snapshot)
  })

  it('deduplicates route entries without changing their meaning', () => {
    expect(parseHostProtectedRoutes({ ...snapshot, protectedRoutes: ['10.10.10.0/24', '10.10.10.0/24'] })?.protectedRoutes)
      .toEqual(['10.10.10.0/24'])
  })

  it('fails closed for unavailable, partial or empty snapshots', () => {
    expect(parseHostProtectedRoutes({ ...snapshot, available: false })).toBeNull()
    expect(parseHostProtectedRoutes({ ...snapshot, partial: true })).toBeNull()
    expect(parseHostProtectedRoutes({ ...snapshot, protectedRoutes: [] })).toBeNull()
  })

  it.each([
    ['10.0.0.0/33'],
    ['2001:db8::/129'],
    ['10.0.0.0/-1'],
    ['10.0.0.0/24/extra'],
    ['not-an-ip/24'],
    ['10.0.0.0'],
  ])('rejects malformed CIDR %s', (route) => {
    expect(parseHostProtectedRoutes({ ...snapshot, protectedRoutes: [route] })).toBeNull()
  })

  it('rejects unknown fields and oversized snapshots', () => {
    expect(parseHostProtectedRoutes({ ...snapshot, secret: 'must-not-be-accepted' })).toBeNull()
    expect(parseHostProtectedRoutes({ ...snapshot, protectedRoutes: new Array(513).fill('10.0.0.0/24') })).toBeNull()
  })
})
