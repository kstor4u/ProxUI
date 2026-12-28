import { createHash, createHmac, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { env } from '../config/env.js'

export interface WireGuardPeer {
  name: string
  profile: 'lan' | 'backup' | 'internet' | 'tor'
  address: string
  exit: string
}

export class WireGuardManagerError extends Error {
  constructor(public readonly status = 503) {
    super('WireGuard manager unavailable.')
    this.name = 'WireGuardManagerError'
  }
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<Buffer> {
  const declaredLength = response.headers.get('content-length')
  if (declaredLength && /^\\d+$/.test(declaredLength) && Number(declaredLength) > maxBytes) {
    throw new WireGuardManagerError(503)
  }
  if (!response.body) throw new WireGuardManagerError(503)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new WireGuardManagerError(503)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

function managerConfiguration(): { url: string; token: string } {
  if (!env.WG_MANAGER_URL || !env.WG_MANAGER_TOKEN) throw new WireGuardManagerError(503)
  return { url: env.WG_MANAGER_URL, token: env.WG_MANAGER_TOKEN }
}

async function managerRequest(path: string, method = 'GET', body?: Record<string, string>): Promise<Response> {
  const { url, token } = managerConfiguration()
  const rawBody = body ? JSON.stringify(body) : ''
  const timestamp = Date.now().toString()
  const nonce = randomBytes(16).toString('hex')
  const bodyDigest = createHash('sha256').update(rawBody).digest('hex')
  const canonical = [method, path, timestamp, nonce, bodyDigest].join('\n')
  const signature = createHmac('sha256', Buffer.from(token, 'hex')).update(canonical).digest('hex')
  let response: Response
  try {
    response = await fetch(url + path, {
      method,
      headers: {
        Accept: 'application/json, text/plain',
        'X-WG-Timestamp': timestamp,
        'X-WG-Nonce': nonce,
        'X-WG-Signature': signature,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: rawBody } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(40_000),
    })
  } catch {
    throw new WireGuardManagerError(503)
  }
  return response
}

export async function listWireGuardPeers(): Promise<WireGuardPeer[]> {
  const response = await managerRequest('/v1/peers')
  if (!response.ok) throw new WireGuardManagerError(response.status === 403 ? 503 : 503)
  try {
    const payload = JSON.parse((await readBoundedBody(response, 64 * 1024)).toString('utf8')) as { peers?: unknown }
    if (!Array.isArray(payload.peers) || payload.peers.length > 254) throw new Error('invalid')
    return payload.peers.map((peer): WireGuardPeer => {
      if (!peer || typeof peer !== 'object') throw new Error('invalid')
      const value = peer as Record<string, unknown>
      if (typeof value.name !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(value.name)
        || !['lan', 'backup', 'internet', 'tor'].includes(String(value.profile))
        || typeof value.address !== 'string' || isIP(value.address) !== 4
        || typeof value.exit !== 'string' || value.exit.length > 32) throw new Error('invalid')
      return { name: value.name, profile: value.profile as WireGuardPeer['profile'], address: value.address, exit: value.exit }
    })
  } catch {
    throw new WireGuardManagerError(503)
  }
}

function hasWireGuardKey(config: string, keyName: 'PrivateKey' | 'PublicKey'): boolean {
  const match = config.match(new RegExp('^' + keyName + '\\s*=\\s*([A-Za-z0-9+/]+={0,2})\\s*
  const response = await managerRequest('/v1/peers', 'POST', input)
  if (response.status === 409) throw new WireGuardManagerError(409)
  if (!response.ok) throw new WireGuardManagerError(503)
  try {
    const config = (await readBoundedBody(response, 16_384)).toString('utf8')
    if (!isWireGuardConfig(config)) throw new WireGuardManagerError(503)
    return config
  } catch {
    // The peer was created by the manager but its secret could not be safely
    // delivered. Best-effort rollback prevents an inaccessible orphan peer.
    try {
      await managerRequest('/v1/peers/' + encodeURIComponent(input.name), 'DELETE')
    } catch {
      // Preserve the original failure; the manager's peer inventory remains
      // available for an administrator to identify any failed cleanup.
    }
    throw new WireGuardManagerError(503)
  }
}

export async function getWireGuardPeerConfig(name: string): Promise<string> {
  const response = await managerRequest('/v1/peers/' + encodeURIComponent(name) + '/config')
  if (response.status === 404) throw new WireGuardManagerError(404)
  if (!response.ok) throw new WireGuardManagerError(503)
  const config = (await readBoundedBody(response, 16_384)).toString('utf8')
  if (!isWireGuardConfig(config)) throw new WireGuardManagerError(503)
  return config
}

export async function getWireGuardPeerQr(name: string): Promise<Buffer> {
  const response = await managerRequest('/v1/peers/' + encodeURIComponent(name) + '/qr')
  if (response.status === 404) throw new WireGuardManagerError(404)
  if (!response.ok) throw new WireGuardManagerError(503)
  const image = await readBoundedBody(response, 262_144)
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  if (image.length < 64 || image.length > 262_144 || !image.subarray(0, 8).equals(pngSignature)) {
    throw new WireGuardManagerError(503)
  }
  return image
}

export async function revokeWireGuardPeer(name: string): Promise<void> {
  const response = await managerRequest('/v1/peers/' + encodeURIComponent(name), 'DELETE')
  if (response.status === 404) throw new WireGuardManagerError(404)
  if (response.status !== 204) throw new WireGuardManagerError(503)
}
, 'm'))
  if (!match) return false
  const encoded = match[1]
  const decoded = Buffer.from(encoded, 'base64')
  return decoded.length === 32 && decoded.toString('base64') === encoded
}

function isWireGuardConfig(config: string): boolean {
  return config.length >= 80
    && /^\\[Interface\\]\\s/m.test(config)
    && hasWireGuardKey(config, 'PrivateKey')
    && /^\\[Peer\\]\\s/m.test(config)
    && hasWireGuardKey(config, 'PublicKey')
}

export async function createWireGuardPeer(input: { name: string; profile: WireGuardPeer['profile'] }): Promise<string> {
  const response = await managerRequest('/v1/peers', 'POST', input)
  if (response.status === 409) throw new WireGuardManagerError(409)
  if (!response.ok) throw new WireGuardManagerError(503)
  try {
    const config = (await readBoundedBody(response, 16_384)).toString('utf8')
    if (config.length < 80 || !/^\\[Interface\\]\\s/m.test(config)
      || !/^PrivateKey\\s*=\\s*[A-Za-z0-9+/]{40,}=?\\s*$/m.test(config)
      || !/^\\[Peer\\]\\s/m.test(config)
      || !/^PublicKey\\s*=\\s*[A-Za-z0-9+/]{40,}=?\\s*$/m.test(config)) {
      throw new WireGuardManagerError(503)
    }
    return config
  } catch {
    // The peer was created by the manager but its secret could not be safely
    // delivered. Best-effort rollback prevents an inaccessible orphan peer.
    try {
      await managerRequest('/v1/peers/' + encodeURIComponent(input.name), 'DELETE')
    } catch {
      // Preserve the original failure; the manager's peer inventory remains
      // available for an administrator to identify any failed cleanup.
    }
    throw new WireGuardManagerError(503)
  }
}

export async function getWireGuardPeerConfig(name: string): Promise<string> {
  const response = await managerRequest('/v1/peers/' + encodeURIComponent(name) + '/config')
  if (response.status === 404) throw new WireGuardManagerError(404)
  if (!response.ok) throw new WireGuardManagerError(503)
  const config = await response.text()
  if (config.length < 80 || config.length > 16_384 || !config.includes('[Interface]') || !config.includes('PrivateKey = ')) {
    throw new WireGuardManagerError(503)
  }
  return config
}

export async function getWireGuardPeerQr(name: string): Promise<Buffer> {
  const response = await managerRequest('/v1/peers/' + encodeURIComponent(name) + '/qr')
  if (response.status === 404) throw new WireGuardManagerError(404)
  if (!response.ok) throw new WireGuardManagerError(503)
  const image = await readBoundedBody(response, 262_144)
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  if (image.length < 64 || image.length > 262_144 || !image.subarray(0, 8).equals(pngSignature)) {
    throw new WireGuardManagerError(503)
  }
  return image
}

export async function revokeWireGuardPeer(name: string): Promise<void> {
  const response = await managerRequest('/v1/peers/' + encodeURIComponent(name), 'DELETE')
  if (response.status === 404) throw new WireGuardManagerError(404)
  if (response.status !== 204) throw new WireGuardManagerError(503)
}
