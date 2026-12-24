import { createHash } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { isIP } from 'node:net'

export type DnsEvidenceRequirement = {
  hostname: string
  recordType: 'A' | 'AAAA' | 'CNAME'
  target: string
}

export type DnsEvidenceRecord = {
  hostname: string
  recordType: DnsEvidenceRequirement['recordType']
  state: 'passed' | 'blocked' | 'unknown'
  observedAt: string
  observedValues: string[]
  minimumTtlSeconds: number | null
}

export type DnsEvidence = {
  state: 'passed' | 'blocked' | 'unknown'
  observedAt: string
  digest: string
  records: DnsEvidenceRecord[]
}

type ResolverLike = {
  resolve4(hostname: string, options: { ttl: true }): Promise<Array<{ address: string; ttl: number }>>
  resolve6(hostname: string, options: { ttl: true }): Promise<Array<{ address: string; ttl: number }>>
  resolveCname(hostname: string): Promise<string[]>
  cancel(): void
}

function normalizeValue(value: string, type: DnsEvidenceRequirement['recordType']) {
  if (type === 'A') return value
  if (type === 'AAAA') {
    try { return new URL('http://[' + value + ']').hostname.slice(1, -1).toLowerCase() } catch { return value.toLowerCase() }
  }
  return value.replace(/\.$/, '').toLowerCase()
}

function validRequirement(value: DnsEvidenceRequirement) {
  if (!/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value.hostname)) return false
  if (value.recordType === 'A') return isIP(value.target) === 4
  if (value.recordType === 'AAAA') return isIP(value.target) === 6
  return /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value.target)
}

async function collectOne(
  requirement: DnsEvidenceRequirement,
  now: Date,
  resolverFactory: () => ResolverLike,
): Promise<DnsEvidenceRecord> {
  const observedAt = now.toISOString()
  if (!validRequirement(requirement)) {
    return { hostname: requirement.hostname, recordType: requirement.recordType, state: 'unknown', observedAt, observedValues: [], minimumTtlSeconds: null }
  }

  const resolver = resolverFactory()
  try {
    let values: string[]
    let ttls: number[] = []
    if (requirement.recordType === 'A') {
      const answers = await resolver.resolve4(requirement.hostname, { ttl: true })
      values = answers.slice(0, 16).map((answer) => answer.address)
      ttls = answers.slice(0, 16).map((answer) => answer.ttl).filter((ttl) => Number.isSafeInteger(ttl) && ttl >= 0)
    } else if (requirement.recordType === 'AAAA') {
      const answers = await resolver.resolve6(requirement.hostname, { ttl: true })
      values = answers.slice(0, 16).map((answer) => answer.address)
      ttls = answers.slice(0, 16).map((answer) => answer.ttl).filter((ttl) => Number.isSafeInteger(ttl) && ttl >= 0)
    } else {
      values = (await resolver.resolveCname(requirement.hostname)).slice(0, 16)
    }
    const normalized = [...new Set(values.map((value) => normalizeValue(value, requirement.recordType)))].sort().slice(0, 16)
    const expected = normalizeValue(requirement.target, requirement.recordType)
    return {
      hostname: requirement.hostname.toLowerCase(),
      recordType: requirement.recordType,
      state: normalized.includes(expected) ? 'passed' : 'blocked',
      observedAt,
      observedValues: normalized,
      minimumTtlSeconds: ttls.length ? Math.min(...ttls) : null,
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    const definitiveAbsence = code === 'ENODATA' || code === 'ENOTFOUND' || code === 'ENONAME'
    return {
      hostname: requirement.hostname.toLowerCase(),
      recordType: requirement.recordType,
      state: definitiveAbsence ? 'blocked' : 'unknown',
      observedAt,
      observedValues: [],
      minimumTtlSeconds: null,
    }
  } finally {
    resolver.cancel()
  }
}

/** Queries only declared DNS records; it never opens a connection to a resolved address. */
export async function collectApplicationDnsEvidence(
  requirements: DnsEvidenceRequirement[],
  options: {
    now?: Date
    resolverFactory?: () => ResolverLike
    concurrency?: number
  } = {},
): Promise<DnsEvidence> {
  const now = options.now ?? new Date()
  if (!Number.isFinite(now.getTime()) || requirements.length > 32) throw new Error('Invalid DNS evidence request')
  const resolverFactory = options.resolverFactory ?? (() => new Resolver({ timeout: 1_500, tries: 1 }))
  const concurrency = options.concurrency ?? 4
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 4) throw new Error('Invalid DNS evidence concurrency')

  const records: DnsEvidenceRecord[] = []
  for (let offset = 0; offset < requirements.length; offset += concurrency) {
    const batch = requirements.slice(offset, offset + concurrency)
    records.push(...await Promise.all(batch.map((requirement) => collectOne(requirement, now, resolverFactory))))
  }
  const state = records.some((record) => record.state === 'blocked') ? 'blocked'
    : records.some((record) => record.state === 'unknown') ? 'unknown' : 'passed'
  const observedAt = now.toISOString()
  // Observation time and remaining TTL are audit metadata, not desired-state identity; excluding them keeps approval CAS stable across an otherwise identical recheck.
  const digestRecords = records.map(({ observedAt: _observedAt, minimumTtlSeconds: _ttl, ...record }) => record)
  const digest = createHash('sha256').update(JSON.stringify({ state, records: digestRecords }), 'utf8').digest('hex')
  return { state, observedAt, digest, records }
}
