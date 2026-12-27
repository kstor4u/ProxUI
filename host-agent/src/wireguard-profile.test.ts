import { describe, expect, it } from 'vitest'
import { validateHostWireGuardProfile, validateHostWireGuardProfileWithLiveManagementRoutes, validateHostWireGuardProfileWithManagementRoutes } from './wireguard-profile.js'

const publicKey = Buffer.alloc(32, 7).toString('base64')
const validProfile = {
  interfaceName: 'wg0',
  addresses: ['10.8.0.2/32', 'fd00:8::2/128'],
  peerPublicKey: publicKey,
  endpoint: { host: 'vpn.example.net', port: 51820 },
  allowedIps: ['10.8.0.0/24', 'fd00:8::/64'],
  persistentKeepaliveSeconds: 25,
}

describe('host-agent WireGuard profile validation', () => {
  it('accepts a bounded secret-free profile candidate', () => {
    expect(validateHostWireGuardProfile(validProfile)).toEqual({ success: true, data: validProfile })
  })

  it.each([
    { ...validProfile, PrivateKey: 'sensitive-private-key-value' },
    { ...validProfile, PresharedKey: 'sensitive-preshared-key-value' },
    { ...validProfile, unexpected: 'value' },
    { ...validProfile, interfaceName: '../../etc/wg0' },
    { ...validProfile, interfaceName: '..' },
    { ...validProfile, addresses: ['10.8.0.2/33'] },
    { ...validProfile, addresses: ['192.0.2.1/0'] },
    { ...validProfile, addresses: ['::/0'] },
    { ...validProfile, addresses: ['10.0.0.0/5'] },
    { ...validProfile, addresses: ['fd00::/5'] },
    { ...validProfile, addresses: ['not-an-address/24'] },
    { ...validProfile, addresses: ['10.8.0.2/32', '10.8.0.2/32'] },
    { ...validProfile, peerPublicKey: 'not-a-key' },
    { ...validProfile, peerPublicKey: Buffer.alloc(32).toString('base64') },
    { ...validProfile, endpoint: { host: 'https://vpn.example.net/path', port: 51820 } },
    { ...validProfile, endpoint: { host: 'vpn.example.net', port: 65536 } },
    { ...validProfile, endpoint: { host: 'vpn.example.net', port: 51820, password: 'secret' } },
    { ...validProfile, allowedIps: ['0.0.0.0/0'] },
    { ...validProfile, allowedIps: ['10.8.0.0/0'] },
    { ...validProfile, allowedIps: ['2001:db8::1/0'] },
    { ...validProfile, allowedIps: ['::/0'] },
    { ...validProfile, allowedIps: ['10.0.0.0/5'] },
    { ...validProfile, allowedIps: ['fd00::/5'] },
    { ...validProfile, allowedIps: ['10.8.0.0/24', '10.8.0.0/24'] },
    { ...validProfile, persistentKeepaliveSeconds: 121 },
    { ...validProfile, addresses: new Array(9).fill('10.8.0.2/32') },
    { ...validProfile, allowedIps: new Array(33).fill('10.8.0.0/24') },
  ])('rejects invalid or unsafe profile candidates', value => {
    expect(validateHostWireGuardProfile(value).success).toBe(false)
  })

  it('does not echo supplied secret values in validation errors', () => {
    const secret = 'never-echo-this-private-key'
    const result = validateHostWireGuardProfile({ ...validProfile, PrivateKey: secret })
    expect(result.success).toBe(false)
    expect(JSON.stringify(result)).not.toContain(secret)
    const secretFieldName = 'never-echo-this-as-a-field-name'
    const fieldNameResult = validateHostWireGuardProfile({ ...validProfile, [secretFieldName]: 'value' })
    expect(JSON.stringify(fieldNameResult)).not.toContain(secretFieldName)
  })

  it('rejects AllowedIPs that overlap a protected management or endpoint route', () => {
    const candidate = { ...validProfile, allowedIps: ['192.168.1.0/24'] }
    const result = validateHostWireGuardProfileWithManagementRoutes(candidate, ['192.168.1.4/32'])
    expect(result).toEqual({
      success: false,
      errors: [{ field: 'allowedIps.0', code: 'management-route-overlap' }],
    })
    expect(JSON.stringify(result)).not.toContain('192.168.1')
  })

  it('protects the resolved WireGuard endpoint route from being captured by AllowedIPs', () => {
    const candidate = { ...validProfile, allowedIps: ['85.69.95.0/24'] }
    expect(validateHostWireGuardProfileWithManagementRoutes(candidate, ['85.69.95.35/32'])).toEqual({
      success: false,
      errors: [{ field: 'allowedIps.0', code: 'management-route-overlap' }],
    })
  })

  it('accepts a profile when protected management routes are disjoint', () => {
    const result = validateHostWireGuardProfileWithManagementRoutes(
      validProfile,
      ['192.168.1.0/24', '85.69.95.35/32', 'fd00:99::/48'],
    )
    expect(result).toEqual({ success: true, data: validProfile })
  })

  it('fails closed when the management-route context is missing or malformed', () => {
    expect(validateHostWireGuardProfileWithManagementRoutes(validProfile, [])).toEqual({
      success: false,
      errors: [{ field: 'managementPath', code: 'management-route-unavailable' }],
    })
    expect(validateHostWireGuardProfileWithManagementRoutes(validProfile, ['invalid/24'])).toEqual({
      success: false,
      errors: [{ field: 'managementPath', code: 'management-route-unavailable' }],
    })
  })


  it('uses live NetworkManager routes and every resolved endpoint address in preflight', async () => {
    const routeReader = {
      readProtectedRoutes: async () => ({
        apiVersion: 1 as const, available: true, partial: false,
        observedAt: '2026-01-01T00:00:00.000Z',
        protectedRoutes: ['192.168.1.0/24', '10.10.10.1/32'],
      }),
    }
    const result = await validateHostWireGuardProfileWithLiveManagementRoutes(
      validProfile,
      routeReader,
      async hostname => {
        expect(hostname).toBe('vpn.example.net')
        return [
          { address: '85.69.95.35', family: 4 },
          { address: '2001:db8:ffff::35', family: 6 },
        ]
      },
    )
    expect(result).toEqual({ success: true, data: validProfile })
  })

  it('rejects AllowedIPs that capture any resolved endpoint address', async () => {
    const routeReader = {
      readProtectedRoutes: async () => ({
        apiVersion: 1 as const, available: true, partial: false,
        observedAt: '2026-01-01T00:00:00.000Z', protectedRoutes: ['192.168.1.0/24'],
      }),
    }
    const candidate = { ...validProfile, allowedIps: ['85.69.95.0/24'] }
    const result = await validateHostWireGuardProfileWithLiveManagementRoutes(
      candidate, routeReader, async () => [{ address: '85.69.95.35', family: 4 }],
    )
    expect(result).toEqual({
      success: false,
      errors: [{ field: 'allowedIps.0', code: 'management-route-overlap' }],
    })
  })

  it('fails closed on partial route snapshots, DNS failures and malformed resolutions', async () => {
    const partialReader = {
      readProtectedRoutes: async () => ({
        apiVersion: 1 as const, available: true, partial: true,
        observedAt: '2026-01-01T00:00:00.000Z', protectedRoutes: ['192.168.1.0/24'],
      }),
    }
    const completeReader = {
      readProtectedRoutes: async () => ({
        apiVersion: 1 as const, available: true, partial: false,
        observedAt: '2026-01-01T00:00:00.000Z', protectedRoutes: ['192.168.1.0/24'],
      }),
    }
    const unavailable = await validateHostWireGuardProfileWithLiveManagementRoutes(validProfile, partialReader, async () => [])
    expect(unavailable).toEqual({ success: false, errors: [{ field: 'managementPath', code: 'management-route-unavailable' }] })
    const dnsFailure = await validateHostWireGuardProfileWithLiveManagementRoutes(validProfile, completeReader, async () => { throw new Error('private DNS detail') })
    expect(dnsFailure).toEqual({ success: false, errors: [{ field: 'managementPath', code: 'management-route-unavailable' }] })
    const malformed = await validateHostWireGuardProfileWithLiveManagementRoutes(validProfile, completeReader, async () => [{ address: 'not-an-ip', family: 4 }])
    expect(malformed).toEqual({ success: false, errors: [{ field: 'managementPath', code: 'management-route-unavailable' }] })
  })

  it('uses literal endpoint IPs without performing DNS resolution', async () => {
    const routeReader = {
      readProtectedRoutes: async () => ({
        apiVersion: 1 as const, available: true, partial: false,
        observedAt: '2026-01-01T00:00:00.000Z', protectedRoutes: ['192.168.1.0/24'],
      }),
    }
    const lookup = async () => { throw new Error('DNS must not be queried for an IP literal') }
    const candidate = { ...validProfile, endpoint: { host: '85.69.95.35', port: 51820 } }
    expect(await validateHostWireGuardProfileWithLiveManagementRoutes(candidate, routeReader, lookup))
      .toEqual({ success: true, data: candidate })
  })

  it('rejects malformed inputs and hostile getters without throwing', () => {
    expect(validateHostWireGuardProfile(null).success).toBe(false)
    expect(validateHostWireGuardProfile('PrivateKey=secret').success).toBe(false)
    expect(validateHostWireGuardProfile({ ...validProfile, allowedIps: ['192.0.2.0/999'] }).success).toBe(false)
    const hostile = Object.defineProperty({}, 'interfaceName', { enumerable: true, get: () => { throw new Error('secret') } })
    expect(validateHostWireGuardProfile(hostile).success).toBe(false)
  })

  it('rejects sparse address arrays and unknown endpoint keys', () => {
    expect(validateHostWireGuardProfile({ ...validProfile, addresses: new Array(1) }).success).toBe(false)
    expect(validateHostWireGuardProfile({
      ...validProfile,
      endpoint: { host: 'vpn.example.net', port: 51820, privateKey: 'secret' },
    }).success).toBe(false)
  })
})
