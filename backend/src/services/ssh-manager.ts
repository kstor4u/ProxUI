import { createHash, createHmac, randomBytes } from 'node:crypto'
import { env } from '../config/env.js'

export interface SshDevice {
  id: string
  label: string
  fingerprint: string
  createdAt: string
}

export class SshManagerError extends Error {
  constructor(public readonly status = 503) {
    super('SSH manager unavailable.')
    this.name = 'SshManagerError'
  }
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<Buffer> {
  const declaredLength = response.headers.get('content-length')
  if (declaredLength !== null) {
    const length = Number(declaredLength)
    if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes) {
      throw new SshManagerError(503)
    }
  }
  if (!response.body) throw new SshManagerError(503)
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
        throw new SshManagerError(503)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

function configuration(): { url: string; token: string } {
  if (!env.SSH_MANAGER_URL || !env.SSH_MANAGER_TOKEN) throw new SshManagerError(503)
  return { url: env.SSH_MANAGER_URL, token: env.SSH_MANAGER_TOKEN }
}

async function request(path: string, method = 'GET', body?: Record<string, string>): Promise<Response> {
  const { url, token } = configuration()
  const rawBody = body ? JSON.stringify(body) : ''
  const timestamp = Date.now().toString()
  const nonce = randomBytes(16).toString('hex')
  const digest = createHash('sha256').update(rawBody).digest('hex')
  const canonical = [method, path, timestamp, nonce, digest].join('\n')
  const signature = createHmac('sha256', Buffer.from(token, 'hex')).update(canonical).digest('hex')
  try {
    return await fetch(url + path, {
      method,
      headers: {
        Accept: 'application/json',
        'X-SSH-Timestamp': timestamp,
        'X-SSH-Nonce': nonce,
        'X-SSH-Signature': signature,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: rawBody } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new SshManagerError(503)
  }
}

export async function listSshDevices(): Promise<SshDevice[]> {
  const response = await request('/v1/devices')
  if (!response.ok) throw new SshManagerError(503)
  try {
    const payload = JSON.parse((await readBoundedBody(response, 64 * 1024)).toString('utf8')) as { devices?: unknown }
    if (!Array.isArray(payload.devices) || payload.devices.length > 256) throw new Error('invalid')
    return payload.devices.map((item): SshDevice => {
      if (!item || typeof item !== 'object') throw new Error('invalid')
      const value = item as Record<string, unknown>
      if (typeof value.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(value.id)
        || typeof value.label !== 'string' || value.label.length < 1 || value.label.length > 64
        || typeof value.fingerprint !== 'string' || !/^SHA256:[A-Za-z0-9+/]+$/.test(value.fingerprint)
        || typeof value.createdAt !== 'string' || value.createdAt.length > 64) throw new Error('invalid')
      return { id: value.id, label: value.label, fingerprint: value.fingerprint, createdAt: value.createdAt }
    })
  } catch {
    throw new SshManagerError(503)
  }
}

export async function addSshDevice(input: { id: string; label: string; publicKey: string }): Promise<SshDevice> {
  const response = await request('/v1/devices', 'POST', input)
  if (response.status === 400) throw new SshManagerError(400)
  if (response.status === 409) throw new SshManagerError(409)
  if (!response.ok) throw new SshManagerError(503)
  try {
    const value = JSON.parse((await readBoundedBody(response, 16 * 1024)).toString('utf8')) as Record<string, unknown>
    if (value.id !== input.id || value.label !== input.label || typeof value.fingerprint !== 'string'
      || !/^SHA256:[A-Za-z0-9+/]+$/.test(value.fingerprint) || typeof value.createdAt !== 'string') throw new Error('invalid')
    return { id: input.id, label: input.label, fingerprint: value.fingerprint, createdAt: value.createdAt }
  } catch {
    throw new SshManagerError(503)
  }
}

export async function revokeSshDevice(id: string): Promise<void> {
  const response = await request('/v1/devices/' + encodeURIComponent(id), 'DELETE')
  if (response.status === 404) throw new SshManagerError(404)
  if (response.status !== 204) throw new SshManagerError(503)
}
