import { describe, expect, it } from 'vitest'
import { findWireGuardManagementRouteConflicts } from './wireguard-route-safety.js'

describe('WireGuard management route conflict guard', () => {
  it('detects an allowed IPv4 subnet overlapping the management LAN', () => {
    expect(findWireGuardManagementRouteConflicts(
      ['192.168.1.0/24'],
      ['192.168.1.4/32'],
    )).toEqual([{ allowedIpIndex: 0, protectedRouteIndex: 0 }])
  })

  it('detects a narrower allowed host route inside a protected management subnet', () => {
    expect(findWireGuardManagementRouteConflicts(
      ['192.168.1.4/32'],
      ['192.168.1.0/24'],
    )).toEqual([{ allowedIpIndex: 0, protectedRouteIndex: 0 }])
  })

  it('detects broader allowed routes containing protected subnets', () => {
    expect(findWireGuardManagementRouteConflicts(
      ['10.0.0.0/8'],
      ['10.10.10.0/24'],
    )).toEqual([{ allowedIpIndex: 0, protectedRouteIndex: 0 }])
  })

  it('detects IPv6 overlap including compressed and expanded forms', () => {
    expect(findWireGuardManagementRouteConflicts(
      ['fd00:8::/48'],
      ['fd00:0008:0000:0001:0000:0000:0000:0010/128'],
    )).toEqual([{ allowedIpIndex: 0, protectedRouteIndex: 0 }])
  })

  it('detects IPv4-mapped IPv6 overlap', () => {
    expect(findWireGuardManagementRouteConflicts(
      ['::ffff:192.0.2.0/120'],
      ['::ffff:192.0.2.10/128'],
    )).toEqual([{ allowedIpIndex: 0, protectedRouteIndex: 0 }])
  })

  it('does not report disjoint routes or routes from different address families', () => {
    expect(findWireGuardManagementRouteConflicts(
      ['192.168.2.0/24', '2001:db8:2::/64'],
      ['192.168.1.0/24', '2001:db8:1::/64'],
    )).toEqual([])
  })

  it('rejects empty management context and malformed CIDRs instead of failing open', () => {
    expect(() => findWireGuardManagementRouteConflicts(['10.0.0.0/8'], [])).toThrow(
      'management-route-context-required',
    )
    expect(() => findWireGuardManagementRouteConflicts(['bad/24'], ['192.168.1.0/24'])).toThrow(
      'invalid-allowed-route',
    )
    expect(() => findWireGuardManagementRouteConflicts(['10.0.0.0/8'], ['bad/24'])).toThrow(
      'invalid-protected-management-route',
    )
    expect(() => findWireGuardManagementRouteConflicts(new Array(1), ['192.168.1.0/24'])).toThrow(
      'invalid-allowed-route',
    )
    expect(() => findWireGuardManagementRouteConflicts(['10.0.0.0/8'], new Array(1))).toThrow(
      'invalid-protected-management-route',
    )
    expect(() => findWireGuardManagementRouteConflicts(['10.0.0.0/8'], new Array(129).fill('192.168.1.0/24'))).toThrow(
      'management-route-context-required',
    )
  })

  it('returns indexes only and never echoes route values', () => {
    const secretLikeRoute = '10.123.45.0/24'
    const result = findWireGuardManagementRouteConflicts([secretLikeRoute], ['10.123.45.7/32'])
    expect(JSON.stringify(result)).not.toContain(secretLikeRoute)
  })
})
