import { describe, expect, it } from 'vitest'
import { collectApplicationDnsEvidence } from './application-dns-evidence.js'

function resolver(answers: {
  a?: Array<{ address: string; ttl: number }>
  aaaa?: Array<{ address: string; ttl: number }>
  cname?: string[]
  error?: NodeJS.ErrnoException
}) {
  return () => ({
    resolve4: async () => {
      if (answers.error) throw answers.error
      return answers.a ?? []
    },
    resolve6: async () => {
      if (answers.error) throw answers.error
      return answers.aaaa ?? []
    },
    resolveCname: async () => {
      if (answers.error) throw answers.error
      return answers.cname ?? []
    },
    cancel: () => undefined,
  })
}

describe('application DNS read-only evidence', () => {
  const now = new Date('2026-12-24T12:00:00.000Z')

  it('confirms exact A and AAAA targets and records bounded TTL evidence', async () => {
    const a = await collectApplicationDnsEvidence([
      { hostname: 'app.example.com', recordType: 'A', target: '192.0.2.10' },
    ], { now, resolverFactory: resolver({ a: [{ address: '192.0.2.10', ttl: 120 }, { address: '192.0.2.11', ttl: 60 }] }) })
    expect(a.state).toBe('passed')
    expect(a.records[0]).toMatchObject({ state: 'passed', observedValues: ['192.0.2.10', '192.0.2.11'], minimumTtlSeconds: 60 })

    const aaaa = await collectApplicationDnsEvidence([
      { hostname: 'app.example.com', recordType: 'AAAA', target: '2001:db8::1' },
    ], { now, resolverFactory: resolver({ aaaa: [{ address: '2001:db8::1', ttl: 300 }] }) })
    expect(aaaa.state).toBe('passed')
  })

  it('normalizes CNAME targets and blocks a definitive mismatch', async () => {
    const result = await collectApplicationDnsEvidence([
      { hostname: 'app.example.com', recordType: 'CNAME', target: 'origin.example.net' },
    ], { now, resolverFactory: resolver({ cname: ['origin.example.net.'] }) })
    expect(result.state).toBe('passed')

    const mismatch = await collectApplicationDnsEvidence([
      { hostname: 'app.example.com', recordType: 'A', target: '192.0.2.10' },
    ], { now, resolverFactory: resolver({ a: [{ address: '192.0.2.20', ttl: 30 }] }) })
    expect(mismatch.state).toBe('blocked')
  })

  it('treats missing records as blocked and transient resolver errors as unknown', async () => {
    const missing = await collectApplicationDnsEvidence([
      { hostname: 'missing.example.com', recordType: 'A', target: '192.0.2.10' },
    ], { now, resolverFactory: resolver({ error: Object.assign(new Error('missing'), { code: 'ENODATA' }) }) })
    expect(missing.state).toBe('blocked')

    const transient = await collectApplicationDnsEvidence([
      { hostname: 'app.example.com', recordType: 'A', target: '192.0.2.10' },
    ], { now, resolverFactory: resolver({ error: Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }) }) })
    expect(transient.state).toBe('unknown')
  })

  it('fails closed on malformed hostnames and enforces the requirement and concurrency bounds', async () => {
    const invalid = await collectApplicationDnsEvidence([
      { hostname: '127.0.0.1', recordType: 'A', target: '192.0.2.10' },
    ], { now, resolverFactory: resolver({ a: [{ address: '192.0.2.10', ttl: 60 }] }) })
    expect(invalid.records[0]?.state).toBe('unknown')
    await expect(collectApplicationDnsEvidence(new Array(33).fill({
      hostname: 'app.example.com', recordType: 'A', target: '192.0.2.10',
    }), { now })).rejects.toThrow('Invalid DNS evidence request')
    await expect(collectApplicationDnsEvidence([], { now, concurrency: 5 })).rejects.toThrow('Invalid DNS evidence concurrency')
  })

  it('keeps the evidence digest stable when only observation time and remaining TTL change', async () => {
    const first = await collectApplicationDnsEvidence([{ hostname: 'app.example.com', recordType: 'A', target: '192.0.2.10' }], {
      now, resolverFactory: resolver({ a: [{ address: '192.0.2.10', ttl: 120 }] }),
    })
    const second = await collectApplicationDnsEvidence([{ hostname: 'app.example.com', recordType: 'A', target: '192.0.2.10' }], {
      now: new Date('2026-12-24T12:00:30.000Z'), resolverFactory: resolver({ a: [{ address: '192.0.2.10', ttl: 90 }] }),
    })
    expect(first.digest).toBe(second.digest)
  })

  it('produces a stable digest for identical evidence and time', async () => {
    const options = { now, resolverFactory: resolver({ a: [{ address: '192.0.2.10', ttl: 60 }] }) }
    const first = await collectApplicationDnsEvidence([{ hostname: 'app.example.com', recordType: 'A', target: '192.0.2.10' }], options)
    const second = await collectApplicationDnsEvidence([{ hostname: 'app.example.com', recordType: 'A', target: '192.0.2.10' }], options)
    expect(first.digest).toBe(second.digest)
  })
})
