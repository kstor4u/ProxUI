import { createHash } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { connect as tlsConnect } from 'node:tls'

export type TlsEvidenceRequirement = {
  hostname: string
  minimumVersion?: 'TLSv1.2' | 'TLSv1.3'
}

export type TlsEvidenceRecord = {
  hostname: string
  state: 'passed' | 'blocked' | 'unknown'
  observedAt: string
  address: string | null
  protocol: string | null
  validTo: string | null
  fingerprint256: string | null
  reason: 'verified' | 'invalid-hostname' | 'no-address' | 'non-public-address' | 'certificate-invalid' | 'protocol-too-old' | 'connection-unavailable' | 'address-limit-exceeded'
}

export type TlsEvidence = {
  state: 'passed' | 'blocked' | 'unknown'
  observedAt: string
  digest: string
  records: TlsEvidenceRecord[]
}

type Lookup = (hostname: string) => Promise<Array<{ address: string; family: number }>>
type TlsProbe = (input: { address: string; hostname: string; minimumVersion: 'TLSv1.2' | 'TLSv1.3' }) => Promise<{
  protocol: string
  validTo: string
  fingerprint256: string
  authorized: boolean
}>

const blockedIpv4 = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blockedIpv4.addSubnet(address, prefix, 'ipv4')

const globalIpv6 = new BlockList()
globalIpv6.addSubnet('2000::', 3, 'ipv6')
const blockedIpv6 = new BlockList()
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
  ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['3fff::', 20], ['5f00::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) blockedIpv6.addSubnet(address, prefix, 'ipv6')

export function isPublicTlsAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !blockedIpv4.check(address, 'ipv4')
  if (family !== 6 || !globalIpv6.check(address, 'ipv6')) return false
  return !blockedIpv6.check(address, 'ipv6')
}

function validHostname(hostname: string) {
  return /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(hostname)
}

function probeTls(input: { address: string; hostname: string; minimumVersion: 'TLSv1.2' | 'TLSv1.3' }): Promise<{
  protocol: string
  validTo: string
  fingerprint256: string
  authorized: boolean
}> {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({
      host: input.address,
      port: 443,
      servername: input.hostname,
      minVersion: input.minimumVersion,
      rejectUnauthorized: true,
      timeout: 2_000,
    })
    let settled = false
    const finish = (error?: Error, value?: { protocol: string; validTo: string; fingerprint256: string; authorized: boolean }) => {
      if (settled) return
      settled = true
      socket.destroy()
      if (error) reject(error)
      else if (value) resolve(value)
      else reject(new Error('TLS probe returned no evidence'))
    }
    socket.once('secureConnect', () => {
      const certificate = socket.getPeerCertificate()
      const protocol = socket.getProtocol()
      if (!socket.authorized || !protocol || !certificate.valid_to || !certificate.fingerprint256) {
        finish(Object.assign(new Error('TLS certificate validation failed'), { code: 'CERT_INVALID' }))
        return
      }
      finish(undefined, {
        protocol,
        validTo: certificate.valid_to,
        fingerprint256: certificate.fingerprint256,
        authorized: socket.authorized,
      })
    })
    socket.once('timeout', () => finish(Object.assign(new Error('TLS probe timeout'), { code: 'ETIMEDOUT' })))
    socket.once('error', (error) => finish(error))
  })
}

function classifyTlsError(error: unknown): TlsEvidenceRecord['reason'] {
  const code = (error as NodeJS.ErrnoException)?.code ?? ''
  if (code === 'CERT_INVALID' || code.startsWith('ERR_TLS_CERT_') || code.includes('CERT') || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') {
    return 'certificate-invalid'
  }
  if (code === 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH' || code === 'ERR_SSL_UNSUPPORTED_PROTOCOL'
    || code === 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION' || code === 'ERR_SSL_NO_SHARED_CIPHER') return 'protocol-too-old'
  return 'connection-unavailable'
}

/** Performs a bounded TLS 443 handshake only after DNS answers are pinned to public IP literals. */
export async function collectApplicationTlsEvidence(
  requirements: TlsEvidenceRequirement[],
  options: {
    now?: Date
    lookup?: Lookup
    probe?: TlsProbe
    concurrency?: number
  } = {},
): Promise<TlsEvidence> {
  const now = options.now ?? new Date()
  if (!Number.isFinite(now.getTime()) || requirements.length > 32) throw new Error('Invalid TLS evidence request')
  const lookup = options.lookup ?? (async (hostname) => {
    const resolver = new Resolver({ timeout: 1_500, tries: 1 })
    try {
      const [v4, v6] = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)])
      const addresses = [
        ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
        ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
      ]
      if (addresses.length) return addresses
      const errors = [v4, v6].filter((item): item is PromiseRejectedResult => item.status === 'rejected')
      const definitive = errors.length === 2 && errors.every((item) => ['ENODATA', 'ENOTFOUND', 'ENONAME'].includes((item.reason as NodeJS.ErrnoException)?.code ?? ''))
      if (definitive) return []
      throw errors[0]?.reason ?? new Error('DNS lookup unavailable')
    } finally {
      resolver.cancel()
    }
  })
  const probe = options.probe ?? probeTls
  const concurrency = options.concurrency ?? 4
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 4) throw new Error('Invalid TLS evidence concurrency')

  const collectOne = async (requirement: TlsEvidenceRequirement): Promise<TlsEvidenceRecord> => {
    const observedAt = now.toISOString()
    const base = { hostname: requirement.hostname.toLowerCase(), observedAt }
    if (!validHostname(requirement.hostname)) {
      return { ...base, state: 'unknown', address: null, protocol: null, validTo: null, fingerprint256: null, reason: 'invalid-hostname' }
    }
    let addresses: Array<{ address: string; family: number }>
    try {
      addresses = await lookup(requirement.hostname)
    } catch {
      return { ...base, state: 'unknown', address: null, protocol: null, validTo: null, fingerprint256: null, reason: 'no-address' }
    }
    if (!addresses.length) {
      return { ...base, state: 'blocked', address: null, protocol: null, validTo: null, fingerprint256: null, reason: 'no-address' }
    }
    if (addresses.length > 16) {
      return { ...base, state: 'blocked', address: null, protocol: null, validTo: null, fingerprint256: null, reason: 'address-limit-exceeded' }
    }
    // Reject mixed public/private answers rather than choosing a public answer from an unsafe set.
    if (addresses.some((item) => !isPublicTlsAddress(item.address))) {
      return { ...base, state: 'blocked', address: null, protocol: null, validTo: null, fingerprint256: null, reason: 'non-public-address' }
    }
    const address = addresses.map((item) => item.address).sort()[0]!
    const minimumVersion = requirement.minimumVersion ?? 'TLSv1.2'
    try {
      const result = await probe({ address, hostname: requirement.hostname, minimumVersion })
      if (!result.authorized || !result.validTo || !result.fingerprint256) {
        return { ...base, state: 'blocked', address, protocol: result.protocol, validTo: result.validTo || null, fingerprint256: null, reason: 'certificate-invalid' }
      }
      const expiry = Date.parse(result.validTo)
      if (!Number.isFinite(expiry) || expiry <= now.getTime()) {
        return { ...base, state: 'blocked', address, protocol: result.protocol, validTo: result.validTo, fingerprint256: result.fingerprint256, reason: 'certificate-invalid' }
      }
      const minimumMet = minimumVersion === 'TLSv1.3' ? result.protocol === 'TLSv1.3'
        : result.protocol === 'TLSv1.2' || result.protocol === 'TLSv1.3'
      return {
        ...base, state: minimumMet ? 'passed' : 'blocked', address, protocol: result.protocol,
        validTo: result.validTo, fingerprint256: result.fingerprint256,
        reason: minimumMet ? 'verified' : 'protocol-too-old',
      }
    } catch (error) {
      const reason = classifyTlsError(error)
      return { ...base, state: reason === 'certificate-invalid' || reason === 'protocol-too-old' ? 'blocked' : 'unknown',
        address, protocol: null, validTo: null, fingerprint256: null, reason }
    }
  }

  const records: TlsEvidenceRecord[] = []
  for (let offset = 0; offset < requirements.length; offset += concurrency) {
    records.push(...await Promise.all(requirements.slice(offset, offset + concurrency).map(collectOne)))
  }
  const state = records.some((record) => record.state === 'blocked') ? 'blocked'
    : records.some((record) => record.state === 'unknown') ? 'unknown' : 'passed'
  const observedAt = now.toISOString()
  // Recheck timestamps are audit metadata; the certificate and negotiated protocol define evidence identity.
  const digestRecords = records.map(({ observedAt: _observedAt, ...record }) => record)
  const digest = createHash('sha256').update(JSON.stringify({ state, records: digestRecords }), 'utf8').digest('hex')
  return { state, observedAt, digest, records }
}
