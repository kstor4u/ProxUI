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

const wifiScanSchema = z.object({
  apiVersion: z.literal(1),
  interface: z.string().regex(/^[A-Za-z0-9_.:-]{1,15}$/),
  observedAt: z.string().datetime(),
  accessPoints: z.array(z.object({
    ssid: z.string().min(1).max(32),
    bssid: z.string().regex(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/),
    strength: z.number().int().min(0).max(100),
    frequency: z.number().int().min(2000).max(70000),
    security: z.enum(['open', 'secured']),
  }).strict()).max(64),
}).strict()

export type HostWifiScan = z.infer<typeof wifiScanSchema>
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

export function parseHostWifiScan(value: unknown, expectedInterface: string): HostWifiScan | null {
  const parsed = wifiScanSchema.safeParse(value)
  if (!parsed.success || parsed.data.interface !== expectedInterface) return null
  return parsed.data
}

export function getHostWifiScan(socketPath: string, interfaceName: string): Promise<HostWifiScan> {
  if (!socketPath) return Promise.reject(new Error('agent-not-configured'))
  if (!/^[A-Za-z0-9_.:-]{1,15}$/.test(interfaceName)) return Promise.reject(new Error('invalid-interface'))
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, value?: HostWifiScan) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value as HostWifiScan)
    }
    const req = httpRequest({
      socketPath, path: `/v1/wifi/scan?interface=${encodeURIComponent(interfaceName)}`,
      method: 'GET', timeout: 14_000, headers: { Accept: 'application/json' },
    }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > 48 * 1024) { req.destroy(); finish(new Error('agent-response-invalid')); return }
        chunks.push(buffer)
      })
      res.on('end', () => {
        if (res.statusCode === 429) { finish(new Error('scan-rate-limited')); return }
        if (res.statusCode !== 200) { finish(new Error('agent-unavailable')); return }
        try {
          const parsed = parseHostWifiScan(JSON.parse(Buffer.concat(chunks).toString('utf8')), interfaceName)
          if (!parsed) finish(new Error('agent-response-invalid'))
          else finish(undefined, parsed)
        } catch { finish(new Error('agent-response-invalid')) }
      })
      res.on('error', () => finish(new Error('agent-unavailable')))
    })
    req.on('timeout', () => req.destroy(new Error('Host Wi-Fi scan timeout.')))
    req.on('error', () => finish(new Error('agent-unavailable')))
    req.end()
  })
}


const vpnStatusSchema = z.object({
  apiVersion: z.literal(1),
  observedAt: z.string().datetime(),
  state: z.enum(['connected', 'connecting', 'disconnecting', 'disconnected', 'unknown']),
  activeTunnels: z.number().int().min(0).max(128),
}).strict()
export type HostVpnStatus = z.infer<typeof vpnStatusSchema>

export function parseHostVpnStatus(value: unknown): HostVpnStatus | null {
  const parsed = vpnStatusSchema.safeParse(value)
  if (!parsed.success) return null
  if (parsed.data.state === 'connected' && parsed.data.activeTunnels < 1) return null
  if (parsed.data.state === 'disconnected' && parsed.data.activeTunnels !== 0) return null
  return parsed.data
}

export function getHostVpnStatus(socketPath: string): Promise<HostVpnStatus> {
  if (!socketPath) return Promise.reject(new Error('agent-not-configured'))
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, value?: HostVpnStatus) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value as HostVpnStatus)
    }
    const req = httpRequest({ socketPath, path: '/v1/vpn/status', method: 'GET', timeout: 1_500, headers: { Accept: 'application/json' } }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > 8 * 1024) { req.destroy(); finish(new Error('agent-response-invalid')); return }
        chunks.push(buffer)
      })
      res.on('end', () => {
        if (res.statusCode !== 200) { finish(new Error('agent-unavailable')); return }
        try {
          const parsed = parseHostVpnStatus(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          if (!parsed) finish(new Error('agent-response-invalid'))
          else finish(undefined, parsed)
        } catch { finish(new Error('agent-response-invalid')) }
      })
      res.on('error', () => finish(new Error('agent-unavailable')))
    })
    req.on('timeout', () => req.destroy(new Error('Host VPN status timeout.')))
    req.on('error', () => finish(new Error('agent-unavailable')))
    req.end()
  })
}
