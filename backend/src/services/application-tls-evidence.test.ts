import { describe, expect, it } from 'vitest'
import { collectApplicationTlsEvidence, isPublicTlsAddress } from './application-tls-evidence.js'

const now = new Date('2026-12-24T12:00:00.000Z')
const validCertificate = {
  protocol: 'TLSv1.3',
  validTo: 'Dec 24 12:00:00 2027 GMT',
  fingerprint256: 'AA:BB:CC',
  authorized: true,
}

describe('application TLS evidence SSRF boundary', () => {
  it.each([
    '0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.1.1',
    '172.16.0.1', '192.168.1.1', '192.0.2.1', '198.18.0.1', '203.0.113.1',
    '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:192.168.1.1',
    'fc00::1', 'fe80::1', 'ff02::1', '2001:db8::1', '2002::1', '5f00::1',
  ])('rejects non-public address %s', (address) => {
    expect(isPublicTlsAddress(address)).toBe(false)
  })

  it.each(['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111'])('accepts public address %s', (address) => {
    expect(isPublicTlsAddress(address)).toBe(true)
  })

  it('pins the TLS handshake to a vetted public IP and verifies hostname identity', async () => {
    const lookups: string[] = []
    const probes: unknown[] = []
    const result = await collectApplicationTlsEvidence([
      { hostname: 'service.example.com', minimumVersion: 'TLSv1.3' },
    ], {
      now,
      lookup: async (hostname) => {
        lookups.push(hostname)
        return [{ address: '1.1.1.1', family: 4 }]
      },
      probe: async (input) => {
        probes.push(input)
        return validCertificate
      },
    })
    expect(result.state).toBe('passed')
    expect(lookups).toEqual(['service.example.com'])
    expect(probes).toEqual([{ address: '1.1.1.1', hostname: 'service.example.com', minimumVersion: 'TLSv1.3' }])
    expect(result.records[0]).toMatchObject({ state: 'passed', protocol: 'TLSv1.3', reason: 'verified' })
  })

  it('never connects when any DNS answer is private, even if another answer is public', async () => {
    const probe = async () => {
      throw new Error('must not be called')
    }
    const result = await collectApplicationTlsEvidence([
      { hostname: 'mixed.example.com' },
    ], {
      now,
      lookup: async () => [{ address: '1.1.1.1', family: 4 }, { address: '10.0.0.4', family: 4 }],
      probe,
    })
    expect(result.state).toBe('blocked')
    expect(result.records[0]?.reason).toBe('non-public-address')
  })

  it('blocks invalid certificates and protocol downgrades', async () => {
    const invalid = await collectApplicationTlsEvidence([{ hostname: 'service.example.com' }], {
      now, lookup: async () => [{ address: '1.1.1.1', family: 4 }],
      probe: async () => ({ ...validCertificate, authorized: false }),
    })
    expect(invalid.records[0]).toMatchObject({ state: 'blocked', reason: 'certificate-invalid' })

    const oldProtocol = await collectApplicationTlsEvidence([{ hostname: 'service.example.com', minimumVersion: 'TLSv1.3' }], {
      now, lookup: async () => [{ address: '1.1.1.1', family: 4 }],
      probe: async () => ({ ...validCertificate, protocol: 'TLSv1.2' }),
    })
    expect(oldProtocol.records[0]).toMatchObject({ state: 'blocked', reason: 'protocol-too-old' })
  })

  it('keeps TLS evidence digest stable when only observation time changes', async () => {
    const first = await collectApplicationTlsEvidence([{ hostname: 'service.example.com' }], {
      now, lookup: async () => [{ address: '1.1.1.1', family: 4 }], probe: async () => validCertificate,
    })
    const second = await collectApplicationTlsEvidence([{ hostname: 'service.example.com' }], {
      now: new Date('2026-12-24T12:00:30.000Z'), lookup: async () => [{ address: '1.1.1.1', family: 4 }], probe: async () => validCertificate,
    })
    expect(first.digest).toBe(second.digest)
  })

  it('blocks expired certificates even when the probe reports an authorized chain', async () => {
    const expired = await collectApplicationTlsEvidence([{ hostname: 'service.example.com' }], {
      now, lookup: async () => [{ address: '1.1.1.1', family: 4 }],
      probe: async () => ({ ...validCertificate, validTo: 'Dec 24 11:59:59 2026 GMT' }),
    })
    expect(expired.records[0]).toMatchObject({ state: 'blocked', reason: 'certificate-invalid' })
  })

  it('keeps network errors unknown and enforces the request/concurrency bounds', async () => {
    const unavailable = await collectApplicationTlsEvidence([{ hostname: 'service.example.com' }], {
      now, lookup: async () => [{ address: '1.1.1.1', family: 4 }],
      probe: async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) },
    })
    expect(unavailable.records[0]).toMatchObject({ state: 'unknown', reason: 'connection-unavailable' })
    await expect(collectApplicationTlsEvidence(new Array(33).fill({ hostname: 'service.example.com' }), { now }))
      .rejects.toThrow('Invalid TLS evidence request')
    await expect(collectApplicationTlsEvidence([], { now, concurrency: 5 }))
      .rejects.toThrow('Invalid TLS evidence concurrency')
    const tooManyAddresses = await collectApplicationTlsEvidence([{ hostname: 'many.example.com' }], {
      now, lookup: async () => Array.from({ length: 17 }, (_, index) => ({ address: `1.1.1.${index + 1}`, family: 4 })),
      probe: async () => { throw new Error('must not be called') },
    })
    expect(tooManyAddresses.records[0]).toMatchObject({ state: 'blocked', reason: 'address-limit-exceeded' })
  })
})
