import { describe, expect, it } from 'vitest'
import { parseWireGuardClientConfig } from './wireguard-config.js'

const validConfig = `[Interface]
PrivateKey = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
Address = 10.8.0.2/32, fd00::2/128
DNS = 10.8.0.1

[Peer]
PublicKey = AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=
PresharedKey = AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=
Endpoint = vpn.example.net:51820
AllowedIPs = 10.8.0.0/24
PersistentKeepalive = 25
`

describe('parseWireGuardClientConfig', () => {
  it('extracts only non-secret fields from a valid client config', () => {
    const parsed = parseWireGuardClientConfig(validConfig)
    expect(parsed).toEqual({
      addresses: ['10.8.0.2/32', 'fd00::2/128'],
      peerPublicKey: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=',
      endpointHost: 'vpn.example.net',
      endpointPort: '51820',
      allowedIps: ['10.8.0.0/24'],
      keepalive: '25',
    })
    expect(JSON.stringify(parsed)).not.toContain('PrivateKey')
    expect(JSON.stringify(parsed)).not.toContain('PresharedKey')
    expect(JSON.stringify(parsed)).not.toContain('AAAAAAAA')
    expect(JSON.stringify(parsed)).not.toContain('AgICAg')
  })

  it('supports bracketed IPv6 endpoints', () => {
    const parsed = parseWireGuardClientConfig(validConfig.replace('vpn.example.net:51820', '[2001:db8::1]:51820'))
    expect(parsed.endpointHost).toBe('2001:db8::1')
  })

  it('rejects duplicate keys, sections, multiple peers and unsupported directives', () => {
    for (const source of [
      validConfig.replace('Address = 10.8.0.2/32, fd00::2/128', 'Address = 10.8.0.2/32\nAddress = 10.8.0.3/32'),
      validConfig.replace('[Peer]', '[Peer]\n[Peer]'),
      validConfig + '\n[Peer]\nPublicKey = AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=\n',
      validConfig.replace('PersistentKeepalive = 25', 'PostUp = touch /tmp/proxui'),
    ]) expect(() => parseWireGuardClientConfig(source)).toThrow('wireguard-config-invalid')
  })

  it('rejects missing private key, malformed endpoint and oversized input', () => {
    expect(() => parseWireGuardClientConfig(validConfig.replace(/PrivateKey = .*\n/, ''))).toThrow('wireguard-config-invalid')
    expect(() => parseWireGuardClientConfig(validConfig.replace('vpn.example.net:51820', 'vpn.example.net'))).toThrow('wireguard-config-invalid')
    expect(() => parseWireGuardClientConfig('x'.repeat(16 * 1024 + 1))).toThrow('wireguard-config-invalid')
  })
})
