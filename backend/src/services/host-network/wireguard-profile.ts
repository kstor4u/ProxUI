import { isIP } from 'node:net'
import { z } from 'zod'

const MAX_PROFILE_ADDRESSES = 8
const MAX_ALLOWED_IPS = 32

function isCidr(value: string): boolean {
  const parts = value.split('/')
  if (parts.length !== 2) return false
  const [address, prefixText] = parts
  const version = isIP(address)
  if (version === 0 || !/^(0|[1-9][0-9]{0,2})$/.test(prefixText)) return false
  const prefix = Number(prefixText)
  return prefix <= (version === 4 ? 32 : 128)
}

function isDefaultRoute(value: string): boolean {
  return value.endsWith('/0')
}

function isRouteTooBroad(value: string): boolean {
  return Number(value.slice(value.lastIndexOf('/') + 1)) < 6
}

function isEndpointHost(value: string): boolean {
  if (value.length > 253 || value.length === 0 || value.includes('%')) return false
  if (isIP(value) !== 0) return true
  return value.split('.').every((label) =>
    label.length >= 1 &&
    label.length <= 63 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label),
  )
}

function isWireGuardPublicKey(value: string): boolean {
  if (!/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(value)) return false
  const decoded = Buffer.from(value, 'base64')
  return decoded.length === 32 &&
    decoded.toString('base64') === value &&
    decoded.some((byte) => byte !== 0)
}

const cidrSchema = z.string().max(64).refine(isCidr, { message: 'invalid-cidr' })

/**
 * A deliberately limited, secret-free WireGuard candidate description.
 * PrivateKey, PresharedKey, arbitrary options and implicit default routes are
 * rejected. This parser performs no filesystem, D-Bus or network operation.
 */
export const wireGuardProfileSchema = z.object({
  interfaceName: z.string().min(1).max(15).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/)
    .refine((value) => value !== '.' && value !== '..', { message: 'invalid-interface' }),
  addresses: z.array(cidrSchema).min(1).max(MAX_PROFILE_ADDRESSES)
    .refine((values) => new Set(values).size === values.length, { message: 'duplicate-interface-address' })
    .refine((values) => values.every((value) => !isDefaultRoute(value)), { message: 'default-route-not-supported' })
    .refine((values) => values.every((value) => !isRouteTooBroad(value)), { message: 'route-too-broad' }),
  peerPublicKey: z.string().length(44).refine(isWireGuardPublicKey, { message: 'invalid-public-key' }),
  endpoint: z.object({
    host: z.string().max(253).refine(isEndpointHost, { message: 'invalid-endpoint-host' }),
    port: z.number().int().min(1).max(65535),
  }).strict(),
  allowedIps: z.array(cidrSchema).min(1).max(MAX_ALLOWED_IPS)
    .refine((values) => new Set(values).size === values.length, { message: 'duplicate-allowed-ip' })
    .refine((values) => values.every((value) => !isDefaultRoute(value)), { message: 'default-route-not-supported' })
    .refine((values) => values.every((value) => !isRouteTooBroad(value)), { message: 'route-too-broad' }),
  persistentKeepaliveSeconds: z.number().int().min(0).max(120).optional(),
}).strict()

export type WireGuardProfileCandidate = z.infer<typeof wireGuardProfileSchema>

export type WireGuardProfileValidation =
  | { success: true; data: WireGuardProfileCandidate }
  | { success: false; errors: Array<{ field: string; code: string }> }

/**
 * Returns only field paths and stable rule codes. Never return Zod issues or
 * input values because those may contain credentials supplied by a caller.
 */
export function validateWireGuardProfile(value: unknown): WireGuardProfileValidation {
  const parsed = wireGuardProfileSchema.safeParse(value)
  if (parsed.success) return { success: true, data: parsed.data }

  const errors = parsed.error.issues.map((issue) => ({
    field: issue.path.length ? issue.path.map(String).join('.') : 'profile',
    code: issue.code === 'unrecognized_keys' ? 'unknown-field' : (issue.message || 'invalid-value'),
  }))
  return { success: false, errors }
}
