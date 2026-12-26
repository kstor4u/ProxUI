import { request as httpRequest } from 'node:http'
import { isIP } from 'node:net'
import { z } from 'zod'

const protectedRoutesSchema = z.object({
  apiVersion: z.literal(1),
  available: z.literal(true),
  partial: z.literal(false),
  observedAt: z.string().datetime(),
  protectedRoutes: z.array(z.string().max(64)).max(512),
}).strict().superRefine((value, context) => {
  value.protectedRoutes.forEach((route, index) => {
    const [address, prefix, extra] = route.split('/')
    const family = address ? isIP(address) : 0
    const maximum = family === 4 ? 32 : family === 6 ? 128 : 0
    if (extra !== undefined || maximum === 0 || !prefix || !/^(0|[1-9][0-9]{0,2})$/.test(prefix) || Number(prefix) > maximum) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['protectedRoutes', index], message: 'invalid-cidr' })
    }
  })
})

export type HostProtectedRoutes = z.infer<typeof protectedRoutesSchema>

export function parseHostProtectedRoutes(value: unknown): HostProtectedRoutes | null {
  const parsed = protectedRoutesSchema.safeParse(value)
  if (!parsed.success || parsed.data.protectedRoutes.length === 0) return null
  return { ...parsed.data, protectedRoutes: [...new Set(parsed.data.protectedRoutes)] }
}

export function getHostProtectedRoutes(socketPath: string): Promise<HostProtectedRoutes> {
  if (!socketPath) return Promise.reject(new Error('agent-not-configured'))
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error, value?: HostProtectedRoutes) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value as HostProtectedRoutes)
    }
    const req = httpRequest({ socketPath, path: '/v1/routes', method: 'GET', timeout: 6_000, headers: { Accept: 'application/json' } }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > 48 * 1024) { req.destroy(); finish(new Error('agent-response-invalid')); return }
        chunks.push(buffer)
      })
      res.on('end', () => {
        if (res.statusCode !== 200) { finish(new Error('agent-unavailable')); return }
        try {
          const parsed = parseHostProtectedRoutes(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          if (!parsed) finish(new Error('agent-response-invalid'))
          else finish(undefined, parsed)
        } catch { finish(new Error('agent-response-invalid')) }
      })
      res.on('error', () => finish(new Error('agent-unavailable')))
    })
    req.on('timeout', () => req.destroy(new Error('Host route discovery timeout.')))
    req.on('error', () => finish(new Error('agent-unavailable')))
    req.end()
  })
}
