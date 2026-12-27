import { request as httpRequest } from 'node:http'

export type HostWireGuardPreflightResult =
  | { success: true }
  | { success: false; errors: Array<{ field: string; code: string }> }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseHostWireGuardPreflightResult(value: unknown): HostWireGuardPreflightResult | null {
  if (!isRecord(value) || typeof value.success !== 'boolean') return null
  if (value.success) {
    return Object.keys(value).every(key => key === 'success' || key === 'data') && isRecord(value.data)
      ? { success: true }
      : null
  }
  if (!Object.keys(value).every(key => key === 'success' || key === 'errors') || !Array.isArray(value.errors) || value.errors.length < 1 || value.errors.length > 64) return null
  const errors: Array<{ field: string; code: string }> = []
  for (const entry of value.errors) {
    if (!isRecord(entry) || !Object.keys(entry).every(key => key === 'field' || key === 'code') || typeof entry.field !== 'string' || typeof entry.code !== 'string'
      || !/^[A-Za-z][A-Za-z0-9.]{0,63}$/.test(entry.field)
      || !/^[a-z][a-z0-9-]{0,63}$/.test(entry.code)) return null
    errors.push({ field: entry.field, code: entry.code })
  }
  return { success: false, errors }
}

function isSecretFreeProfileShape(profile: Record<string, unknown>): boolean {
  const allowedFields = new Set(['interfaceName', 'addresses', 'peerPublicKey', 'endpoint', 'allowedIps', 'persistentKeepaliveSeconds'])
  if (!Object.keys(profile).every(key => allowedFields.has(key))) return false
  if (typeof profile.interfaceName !== 'string' || typeof profile.peerPublicKey !== 'string'
    || !Array.isArray(profile.addresses) || !profile.addresses.every(value => typeof value === 'string')
    || !Array.isArray(profile.allowedIps) || !profile.allowedIps.every(value => typeof value === 'string')
    || !isRecord(profile.endpoint)
    || !Object.keys(profile.endpoint).every(key => key === 'host' || key === 'port')
    || typeof profile.endpoint.host !== 'string'
    || typeof profile.endpoint.port !== 'number') return false
  return profile.persistentKeepaliveSeconds === undefined
    || typeof profile.persistentKeepaliveSeconds === 'number'
}

export function preflightHostWireGuardProfile(socketPath: string, profile: unknown): Promise<HostWireGuardPreflightResult> {
  if (!socketPath || !isRecord(profile) || !isSecretFreeProfileShape(profile)) {
    return Promise.reject(new Error('invalid-preflight-request'))
  }
  let body: string
  try { body = JSON.stringify(profile) } catch { return Promise.reject(new Error('invalid-preflight-request')) }
  const size = Buffer.byteLength(body)
  if (size < 2 || size > 16 * 1024) return Promise.reject(new Error('invalid-preflight-request'))

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, value?: HostWireGuardPreflightResult) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value as HostWireGuardPreflightResult)
    }
    const req = httpRequest({
      socketPath,
      path: '/v1/wireguard/preflight',
      method: 'POST',
      timeout: 7_000,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Content-Length': String(size) },
    }, (res) => {
      const chunks: Buffer[] = []
      let received = 0
      res.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        received += buffer.length
        if (received > 16 * 1024) { req.destroy(); finish(new Error('agent-response-invalid')); return }
        chunks.push(buffer)
      })
      res.on('end', () => {
        if (res.statusCode !== 200 && res.statusCode !== 422) { finish(new Error('agent-unavailable')); return }
        try {
          const parsed = parseHostWireGuardPreflightResult(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          if (!parsed || (res.statusCode === 200) !== parsed.success) finish(new Error('agent-response-invalid'))
          else finish(undefined, parsed)
        } catch { finish(new Error('agent-response-invalid')) }
      })
      res.on('error', () => finish(new Error('agent-unavailable')))
    })
    req.on('timeout', () => req.destroy(new Error('Host WireGuard preflight timeout.')))
    req.on('error', () => finish(new Error('agent-unavailable')))
    req.end(body)
  })
}
