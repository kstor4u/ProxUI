import { request as httpRequest } from 'node:http'
import { isIP } from 'node:net'
import { z } from 'zod'

const deviceStateSchema = z.enum(['unknown', 'unmanaged', 'unavailable', 'disconnected', 'prepare', 'config', 'ip-config', 'ip-check', 'secondaries', 'activated', 'deactivating', 'failed'])
const statusSchema = z.object({
  apiVersion: z.literal(1),
  available: z.boolean(),
  partial: z.boolean(),
  reason: z.enum(['unsupported-platform', 'network-manager-unavailable']).optional(),
  observedAt: z.string().datetime(),
  networkManager: z.object({
    version: z.string().max(64).nullable(),
    state: z.enum(['unknown', 'asleep', 'disconnected', 'connecting', 'connected-local', 'connected-site', 'connected-global']),
    connectivity: z.enum(['unknown', 'none', 'portal', 'limited', 'full']),
  }).strict().optional(),
  interfaces: z.array(z.object({
    name: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/),
    kind: z.enum(['ethernet', 'wifi', 'other']),
    state: deviceStateSchema,
    addresses: z.array(z.string().max(64).refine((value) => isIP(value) !== 0)).max(32),
  }).strict()).max(128),
}).strict()

export type HostNetworkStatus = z.infer<typeof statusSchema> & { reason?: string }
export type HostNetworkStatusResult = HostNetworkStatus | {
  apiVersion: 1
  available: false
  partial: false
  reason: 'agent-not-configured' | 'agent-unavailable' | 'agent-response-invalid'
  observedAt: string
  interfaces: []
}

function unavailable(reason: HostNetworkStatusResult['reason']): HostNetworkStatusResult {
  return { apiVersion: 1, available: false, partial: false, reason, observedAt: new Date().toISOString(), interfaces: [] }
}

export function parseHostNetworkStatus(value: unknown): HostNetworkStatus | null {
  const parsed = statusSchema.safeParse(value)
  if (!parsed.success) return null
  if (parsed.data.available && (!parsed.data.networkManager || parsed.data.reason !== undefined)) return null
  if (!parsed.data.available && (parsed.data.interfaces.length !== 0 || !parsed.data.reason || parsed.data.networkManager !== undefined)) return null
  return parsed.data
}

export function getHostNetworkStatus(socketPath: string): Promise<HostNetworkStatusResult> {
  if (!socketPath) return Promise.resolve(unavailable('agent-not-configured'))

  return new Promise((resolve) => {
    let settled = false
    const finish = (result: HostNetworkStatusResult) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const req = httpRequest({ socketPath, path: '/v1/status', method: 'GET', timeout: 1_500, headers: { Accept: 'application/json' } }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > 64 * 1024) {
          req.destroy()
          finish(unavailable('agent-response-invalid'))
          return
        }
        chunks.push(buffer)
      })
      res.on('end', () => {
        if (res.statusCode !== 200) { finish(unavailable('agent-unavailable')); return }
        try {
          const parsed = parseHostNetworkStatus(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          finish(parsed ?? unavailable('agent-response-invalid'))
        } catch {
          finish(unavailable('agent-response-invalid'))
        }
      })
      res.on('error', () => finish(unavailable('agent-unavailable')))
    })
    req.on('timeout', () => req.destroy(new Error('Host network agent timeout.')))
    req.on('error', () => finish(unavailable('agent-unavailable')))
    req.end()
  })
}
