import { createHash } from 'node:crypto'
import type { HisVersionEvidence } from './version-policy.js'

export class HisVersionCollectorError extends Error {
  constructor(public readonly code: 'not_allowed' | 'timeout' | 'unavailable' | 'invalid_response' | 'too_large', message: string) {
    super(message)
    this.name = 'HisVersionCollectorError'
  }
}

const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new HisVersionCollectorError('too_large', 'Version source response exceeds the size limit.')
  }
  if (!response.body) throw new HisVersionCollectorError('invalid_response', 'Version source response has no body.')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new HisVersionCollectorError('too_large', 'Version source response exceeds the size limit.')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

/** Fetch one exact GitHub latest-release endpoint; redirects and arbitrary hosts are rejected. */
export async function collectGithubReleaseVersion(input: {
  repository: string
  allowedRepositories: string[]
  maxAgeSeconds: number
  now?: Date
  timeoutMs?: number
  fetcher?: typeof fetch
}): Promise<HisVersionEvidence> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.repository)
    || !input.allowedRepositories.includes(input.repository)
    || !Number.isInteger(input.maxAgeSeconds) || input.maxAgeSeconds < 300 || input.maxAgeSeconds > 2592000) {
    throw new HisVersionCollectorError('not_allowed', 'Version source is not allowlisted.')
  }
  const timeoutMs = input.timeoutMs ?? 5000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 15000) {
    throw new HisVersionCollectorError('not_allowed', 'Version source timeout is outside the allowed range.')
  }

  const [owner, repository] = input.repository.split('/')
  const url = new URL(`https://api.github.com/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(repository!)}/releases/latest`)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const fetcher = input.fetcher ?? fetch
  try {
    const response = await fetcher(url, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ProxUI-version-check' },
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) throw new HisVersionCollectorError('unavailable', 'Version source is unavailable.')
    if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
      throw new HisVersionCollectorError('invalid_response', 'Version source did not return JSON.')
    }
    const body = await readBoundedBody(response, 64 * 1024)
    let payload: unknown
    try { payload = JSON.parse(body) } catch {
      throw new HisVersionCollectorError('invalid_response', 'Version source returned invalid JSON.')
    }
    if (!payload || typeof payload !== 'object' || !('tag_name' in payload) || typeof payload.tag_name !== 'string') {
      throw new HisVersionCollectorError('invalid_response', 'Version source did not return a release tag.')
    }
    const rawVersion = payload.tag_name
    const value = rawVersion.startsWith('v') ? rawVersion.slice(1) : rawVersion
    if (value.length > 128 || !semverPattern.test(value)) {
      throw new HisVersionCollectorError('invalid_response', 'Version source returned an unsupported version.')
    }
    const observedAt = input.now ?? new Date()
    if (!Number.isFinite(observedAt.getTime())) {
      throw new HisVersionCollectorError('invalid_response', 'Version observation time is invalid.')
    }
    return { value, source: 'github-release', observedAt: observedAt.toISOString(), maxAgeSeconds: input.maxAgeSeconds }
  } catch (error) {
    if (error instanceof HisVersionCollectorError) throw error
    if (controller.signal.aborted) throw new HisVersionCollectorError('timeout', 'Version source timed out.')
    throw new HisVersionCollectorError('unavailable', 'Version source request failed.')
  } finally {
    clearTimeout(timer)
  }
}


const ociSourcePattern = /^([a-z0-9.-]{1,253})\/([a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*):([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/

/** Fetch one exact public OCI manifest from a server-allowlisted registry host. */
export async function collectOciRegistryVersion(input: {
  sourceId: string
  allowedRegistryHosts: string[]
  maxAgeSeconds: number
  now?: Date
  timeoutMs?: number
  fetcher?: typeof fetch
}): Promise<HisVersionEvidence> {
  const match = ociSourcePattern.exec(input.sourceId)
  if (!match || !input.allowedRegistryHosts.includes(match[1]!)
    || !Number.isInteger(input.maxAgeSeconds) || input.maxAgeSeconds < 300 || input.maxAgeSeconds > 2592000) {
    throw new HisVersionCollectorError('not_allowed', 'OCI version source is not allowlisted.')
  }
  const timeoutMs = input.timeoutMs ?? 5000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 15000) {
    throw new HisVersionCollectorError('not_allowed', 'Version source timeout is outside the allowed range.')
  }
  const host = match[1]!
  const repository = match[2]!
  const reference = match[3]!
  const url = new URL('https://' + host + '/v2/' + repository.split('/').map(encodeURIComponent).join('/') + '/manifests/' + encodeURIComponent(reference))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const fetcher = input.fetcher ?? fetch
  try {
    const response = await fetcher(url, {
      method: 'GET',
      headers: { Accept: 'application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.v2+json', 'User-Agent': 'ProxUI-version-check' },
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) throw new HisVersionCollectorError('unavailable', 'OCI registry is unavailable or requires authentication.')
    if (!response.headers.get('content-type')?.toLowerCase().includes('json')) {
      throw new HisVersionCollectorError('invalid_response', 'OCI registry did not return JSON.')
    }
    const body = await readBoundedBody(response, 64 * 1024)
    let payload: unknown
    try { payload = JSON.parse(body) } catch {
      throw new HisVersionCollectorError('invalid_response', 'OCI registry returned invalid manifest JSON.')
    }
    if (!payload || typeof payload !== 'object' || !('schemaVersion' in payload) || payload.schemaVersion !== 2) {
      throw new HisVersionCollectorError('invalid_response', 'OCI registry returned an unsupported manifest.')
    }
    const annotations = 'annotations' in payload && payload.annotations && typeof payload.annotations === 'object'
      ? payload.annotations as Record<string, unknown> : {}
    const annotatedVersion = annotations['org.opencontainers.image.version']
    const digestHeader = response.headers.get('docker-content-digest') ?? ''
    const digest = /^sha256:[a-f0-9]{64}$/.test(digestHeader)
      ? digestHeader
      : 'sha256:' + createHash('sha256').update(body, 'utf8').digest('hex')
    const tagIsSemver = semverPattern.test(reference.replace(/^v/, ''))
    const value = typeof annotatedVersion === 'string' && annotatedVersion.length <= 128 && semverPattern.test(annotatedVersion.replace(/^v/, ''))
      ? annotatedVersion.replace(/^v/, '')
      : tagIsSemver ? reference.replace(/^v/, '') : digest
    const observedAt = input.now ?? new Date()
    if (!Number.isFinite(observedAt.getTime())) throw new HisVersionCollectorError('invalid_response', 'Version observation time is invalid.')
    return { value, source: 'container-image', observedAt: observedAt.toISOString(), maxAgeSeconds: input.maxAgeSeconds }
  } catch (error) {
    if (error instanceof HisVersionCollectorError) throw error
    if (controller.signal.aborted) throw new HisVersionCollectorError('timeout', 'OCI registry request timed out.')
    throw new HisVersionCollectorError('unavailable', 'OCI registry request failed.')
  } finally {
    clearTimeout(timer)
  }
}
