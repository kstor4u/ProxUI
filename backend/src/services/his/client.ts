import { lstatSync, readFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { env } from '../../config/env.js'
import { validateHisAgentBaseUrl } from './target.js'
import { hisServices } from './catalog.js'

export const hisStatusServiceIdSchema = z.enum([
  'proxui', 'docker', 'docker-engine', 'docker-apps', 'swag', 'monitor',
  'dns', 'mail', 'crowdsec', 'node', 'xmrig', 'ai', 'wireguard',
])
export type HisStatusServiceId = z.infer<typeof hisStatusServiceIdSchema>

const statusGuestIds: Record<HisStatusServiceId, number> = {
  proxui: 114,
  docker: 103,
  'docker-engine': 103,
  'docker-apps': 103,
  swag: 101,
  monitor: 110,
  dns: 109,
  mail: 108,
  crowdsec: 101,
  node: 107,
  xmrig: 105,
  ai: 111,
  wireguard: 106,
}

// Keep the fixed guest mapping aligned with the HIS catalogue where an
// equivalent catalogue entry exists. Docker sub-probes intentionally share VM 103.
for (const [serviceId, guestId] of Object.entries(statusGuestIds) as Array<[HisStatusServiceId, number]>) {
  const catalogueId = serviceId === 'docker-engine' || serviceId === 'docker-apps' ? 'docker' : serviceId
  const catalogueGuestId = hisServices.find((service) => service.id === catalogueId)?.guestId
  if (catalogueGuestId !== undefined && catalogueGuestId !== guestId) {
    throw new Error(`HIS status guest mapping mismatch for ${serviceId}`)
  }
}

const normalizedStateSchema = z.enum(['running', 'stopped', 'degraded', 'not_found', 'unknown', 'failed'])
const componentSchema = z.object({
  name: z.string().min(1).max(64),
  state: normalizedStateSchema,
}).strict()
const statusResultSchema = z.object({
  schemaVersion: z.literal(1),
  serviceId: hisStatusServiceIdSchema,
  operation: z.literal('status'),
  guestId: z.number().int().min(100).max(999),
  state: normalizedStateSchema,
  components: z.array(componentSchema).max(16),
  observedAt: z.string().datetime({ offset: true }),
}).strict()

const jobSchema = z.object({
  jobId: z.string().uuid(),
  requestId: z.string().uuid(),
  serviceId: hisStatusServiceIdSchema,
  operation: z.literal('status'),
  status: z.enum(['queued', 'running', 'succeeded', 'failed']),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  result: z.object({
    schemaVersion: z.literal(1),
    requestId: z.string().uuid(),
    result: statusResultSchema,
  }).strict().optional(),
  error: z.string().max(64).optional(),
}).strict()

const healthSchema = z.object({
  status: z.literal('ok'),
  protocolVersion: z.literal(1),
}).strict()
const capabilitiesSchema = z.object({
  protocolVersion: z.literal(1),
  operations: z.array(z.literal('status')),
  services: z.array(hisStatusServiceIdSchema),
}).strict()

export type HisAgentJob = z.infer<typeof jobSchema>

export class HisAgentClientError extends Error {
  constructor(
    readonly code: 'not_configured' | 'unavailable' | 'response_invalid' | 'rejected',
    message: string,
  ) {
    super(message)
    this.name = 'HisAgentClientError'
  }
}

function isConfigured(): boolean {
  return Boolean(env.HIS_AGENT_URL && env.HIS_AGENT_CA_FILE && env.HIS_AGENT_CERT_FILE && env.HIS_AGENT_KEY_FILE)
}

function readTlsFile(path: string, kind: 'key' | 'certificate'): Buffer {
  try {
    const info = lstatSync(path)
    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o022) !== 0) {
      throw new Error('permissions')
    }
    if (kind === 'key' && (info.mode & 0o077) !== 0) throw new Error('private_key_permissions')
    const uid = typeof process.getuid === 'function' ? process.getuid() : -1
    // The backend runs as the unprivileged "node" user; mounted mTLS files
    // must be owned by that exact runtime identity, never merely root-readable.
    if (uid < 0 || info.uid !== uid) throw new Error('owner')
    return readFileSync(path)
  } catch {
    throw new HisAgentClientError('not_configured', 'Certificats mTLS HIS indisponibles ou permissions invalides.')
  }
}

function tlsMaterial() {
  if (!isConfigured()) throw new HisAgentClientError('not_configured', 'Agent HIS non configuré.')
  return {
    ca: readTlsFile(env.HIS_AGENT_CA_FILE, 'certificate'),
    cert: readTlsFile(env.HIS_AGENT_CERT_FILE, 'certificate'),
    key: readTlsFile(env.HIS_AGENT_KEY_FILE, 'key'),
  }
}

async function requestAgent<T>(
  path: string,
  method: 'GET' | 'POST',
  schema: z.ZodType<T>,
  body?: Record<string, unknown>,
  expectedStatuses: number[] = [200],
): Promise<T> {
  if (!isConfigured()) throw new HisAgentClientError('not_configured', 'Agent HIS non configuré.')
  const baseUrl = validateHisAgentBaseUrl(env.HIS_AGENT_URL, env.HIS_AGENT_ALLOWED_CIDRS)
  const tls = tlsMaterial()
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, value?: T) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value as T)
    }
    const request = httpsRequest(new URL(path, baseUrl), {
      method,
      ca: tls.ca,
      cert: tls.cert,
      key: tls.key,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      headers: {
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}),
      },
    }, (response) => {
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > 20 * 1024) {
          request.destroy()
          finish(new HisAgentClientError('response_invalid', 'Réponse de l’agent HIS trop volumineuse.'))
          return
        }
        chunks.push(buffer)
      })
      response.on('end', () => {
        if (!expectedStatuses.includes(response.statusCode ?? 0)) {
          const rejected = (response.statusCode ?? 0) >= 400 && (response.statusCode ?? 0) < 500
          finish(new HisAgentClientError(rejected ? 'rejected' : 'unavailable', 'L’agent HIS a refusé la requête ou ne répond pas correctement.'))
          return
        }
        try {
          const parsed = schema.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          if (!parsed.success) {
            finish(new HisAgentClientError('response_invalid', 'Format de réponse de l’agent HIS invalide.'))
            return
          }
          finish(undefined, parsed.data)
        } catch {
          finish(new HisAgentClientError('response_invalid', 'Réponse JSON de l’agent HIS invalide.'))
        }
      })
      response.on('error', () => finish(new HisAgentClientError('unavailable', 'Connexion à l’agent HIS interrompue.')))
    })
    request.setTimeout(8_000, () => request.destroy(new Error('timeout')))
    request.on('error', () => finish(new HisAgentClientError('unavailable', 'Connexion mTLS à l’agent HIS impossible.')))
    request.end(payload)
  })
}

type HisAgentAvailability = {
  available: boolean
  reason?: 'not_configured' | 'unavailable' | 'response_invalid' | 'rejected'
  services: HisStatusServiceId[]
}

// Every page load asks whether the agent is up; avoid two mTLS round trips (and
// up to 8 s of timeout when it is down) per request.
const AVAILABLE_TTL_MS = 10_000
const UNAVAILABLE_TTL_MS = 3_000
let availabilityCache: { value: HisAgentAvailability; expiresAt: number } | undefined
let availabilityInFlight: Promise<HisAgentAvailability> | undefined

async function probeAvailability(): Promise<HisAgentAvailability> {
  try {
    await requestAgent('/health', 'GET', healthSchema)
    const capabilities = await requestAgent('/capabilities', 'GET', capabilitiesSchema)
    if (!capabilities.operations.includes('status')) {
      return { available: false, reason: 'response_invalid', services: [] }
    }
    return { available: true, services: capabilities.services }
  } catch (error) {
    return {
      available: false,
      reason: error instanceof HisAgentClientError ? error.code : 'unavailable',
      services: [],
    }
  }
}

export async function getHisAgentStatus(): Promise<HisAgentAvailability> {
  if (!isConfigured()) return { available: false, reason: 'not_configured', services: [] }
  if (availabilityCache && availabilityCache.expiresAt > Date.now()) return availabilityCache.value
  if (!availabilityInFlight) {
    availabilityInFlight = probeAvailability()
      .then((value) => {
        availabilityCache = {
          value,
          expiresAt: Date.now() + (value.available ? AVAILABLE_TTL_MS : UNAVAILABLE_TTL_MS),
        }
        return value
      })
      .finally(() => { availabilityInFlight = undefined })
  }
  return availabilityInFlight
}

/**
 * The agent is authenticated by mTLS, but a response is still only accepted
 * when it describes exactly the job we asked about.
 */
export function assertJobMatches(
  job: HisAgentJob,
  expected: { jobId?: string; requestId?: string; serviceId?: HisStatusServiceId },
): HisAgentJob {
  const mismatch =
    (expected.jobId !== undefined && job.jobId !== expected.jobId) ||
    (expected.requestId !== undefined && job.requestId !== expected.requestId) ||
    (expected.serviceId !== undefined && job.serviceId !== expected.serviceId) ||
    (job.result !== undefined && (
      job.result.requestId !== job.requestId || job.result.result.serviceId !== job.serviceId ||
      (expected.serviceId !== undefined && job.result.result.guestId !== statusGuestIds[expected.serviceId])
    ))
  if (mismatch) throw new HisAgentClientError('response_invalid', 'La réponse de l’agent HIS ne correspond pas à la demande.')
  return job
}

// Status probes are read-only but the agent has a single worker and a bounded
// queue: reuse a probe already queued or running instead of piling up new ones.
const REUSE_WINDOW_MS = 120_000
const lastJobByService = new Map<HisStatusServiceId, { jobId: string; at: number }>()
const pendingSubmissions = new Map<HisStatusServiceId, Promise<HisAgentJob>>()

async function submitNewJob(serviceId: HisStatusServiceId): Promise<HisAgentJob> {
  const requestId = randomUUID()
  const payload = {
    protocolVersion: 1,
    requestId,
    issuedAt: new Date().toISOString(),
    serviceId,
    operation: 'status',
  }
  const job = assertJobMatches(
    await requestAgent('/jobs', 'POST', jobSchema, payload, [200, 202]),
    { requestId, serviceId },
  )
  if (job.status === 'queued' || job.status === 'running') {
    lastJobByService.set(serviceId, { jobId: job.jobId, at: Date.now() })
  } else {
    lastJobByService.delete(serviceId)
  }
  return job
}

async function submitOrReuse(serviceId: HisStatusServiceId): Promise<HisAgentJob> {
  const known = lastJobByService.get(serviceId)
  if (known && Date.now() - known.at < REUSE_WINDOW_MS) {
    try {
      const current = await getHisStatusJob(known.jobId, serviceId)
      if (current.serviceId === serviceId && (current.status === 'queued' || current.status === 'running')) {
        return current
      }
    } catch {
      // Unknown or unreachable previous job: fall through and submit a fresh one.
    }
    lastJobByService.delete(serviceId)
  }
  return submitNewJob(serviceId)
}

export function submitHisStatusJob(serviceId: HisStatusServiceId): Promise<HisAgentJob> {
  const pending = pendingSubmissions.get(serviceId)
  if (pending) return pending
  const created = submitOrReuse(serviceId).finally(() => pendingSubmissions.delete(serviceId))
  pendingSubmissions.set(serviceId, created)
  return created
}

export async function getHisStatusJob(jobId: string, serviceId: HisStatusServiceId): Promise<HisAgentJob> {
  if (!z.string().uuid().safeParse(jobId).success) {
    throw new HisAgentClientError('rejected', 'Identifiant de tâche HIS invalide.')
  }
  return assertJobMatches(
    await requestAgent('/jobs/' + encodeURIComponent(jobId), 'GET', jobSchema),
    { jobId, serviceId },
  )
}

/** Test helper: forget reuse state between tests. */
export function resetHisJobReuseForTests(): void {
  lastJobByService.clear()
  pendingSubmissions.clear()
  availabilityCache = undefined
  availabilityInFlight = undefined
}
