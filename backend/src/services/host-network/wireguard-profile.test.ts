import { describe, expect, it } from 'vitest'
import { validateWireGuardProfile } from './wireguard-profile.js'

const publicKey = Buffer.alloc(32, 7).toString('base64')
const validProfile = {
  interfaceName: 'wg0',
  addresses: ['10.8.0.2/32', 'fd00:8::2/128'],
  peerPublicKey: publicKey,
  endpoint: { host: 'vpn.example.net', port: 51820 },
  allowedIps: ['10.8.0.0/24', 'fd00:8::/64'],
  persistentKeepaliveSeconds: 25,
}

describe('WireGuard profile validation (no side effects)', () => {
  it('accepts a bounded secret-free profile candidate', () => {
    expect(validateWireGuardProfile(validProfile)).toEqual({ success: true, data: validProfile })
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
  ])('rejects invalid or unsafe profile candidates', (value) => {
    expect(validateWireGuardProfile(value).success).toBe(false)
  })

  it('does not echo supplied secret values in validation errors', () => {
    const secret = 'never-echo-this-private-key'
    const result = validateWireGuardProfile({ ...validProfile, PrivateKey: secret })
    expect(result.success).toBe(false)
    expect(JSON.stringify(result)).not.toContain(secret)
  })

  it('rejects malformed inputs without throwing', () => {
    expect(validateWireGuardProfile(null).success).toBe(false)
    expect(validateWireGuardProfile('PrivateKey=secret').success).toBe(false)
    expect(validateWireGuardProfile({ ...validProfile, allowedIps: ['192.0.2.0/999'] }).success).toBe(false)
  })
})
