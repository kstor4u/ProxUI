import { describe, expect, it } from 'vitest'
import { parseHostWireGuardPreflightResult, preflightHostWireGuardProfile } from './wireguard-preflight.js'

describe('host WireGuard preflight response validation', () => {
  it('refuses secret-bearing or non-object profiles before contacting the agent', async () => {
    await expect(preflightHostWireGuardProfile('/tmp/agent.sock', {
      interfaceName: 'wg0', PrivateKey: 'must-never-be-forwarded',
    })).rejects.toThrow('invalid-preflight-request')
    await expect(preflightHostWireGuardProfile('/tmp/agent.sock', {
      interfaceName: 'wg0', addresses: ['10.8.0.2/32'],
      peerPublicKey: Buffer.alloc(32, 7).toString('base64'),
      endpoint: { host: 'vpn.example.net', port: 51820, privateKey: 'nested-secret' },
      allowedIps: ['10.8.0.0/24'],
    })).rejects.toThrow('invalid-preflight-request')
    await expect(preflightHostWireGuardProfile('/tmp/agent.sock', null))
      .rejects.toThrow('invalid-preflight-request')
  })

  it('accepts a successful secret-free host result and exposes only its status', () => {
    expect(parseHostWireGuardPreflightResult({
      success: true,
      data: {
        interfaceName: 'wg0',
        addresses: ['10.8.0.2/32'],
        peerPublicKey: Buffer.alloc(32, 7).toString('base64'),
        endpoint: { host: 'vpn.example.net', port: 51820 },
        allowedIps: ['10.8.0.0/24'],
      },
    })).toEqual({ success: true })
  })

  it('accepts bounded validation errors without echoing profile values', () => {
    expect(parseHostWireGuardPreflightResult({
      success: false,
      errors: [{ field: 'allowedIps.0', code: 'management-route-overlap' }],
    })).toEqual({
      success: false,
      errors: [{ field: 'allowedIps.0', code: 'management-route-overlap' }],
    })
  })

  it.each([
    null,
    [],
    { success: true },
    { success: false, errors: [] },
    { success: false, errors: new Array(65).fill({ field: 'profile', code: 'invalid-value' }) },
    { success: false, errors: [{ field: 'profile', code: 'private key leaked' }] },
    { success: false, errors: [{ field: 'private key leaked', code: 'invalid-value' }] },
    { success: true, data: {}, secret: 'unexpected' },
  ])('rejects malformed or unexpected host responses', value => {
    expect(parseHostWireGuardPreflightResult(value)).toBeNull()
  })
})
