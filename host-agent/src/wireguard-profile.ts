import { isIP } from 'node:net'
import { lookup as dnsLookup } from 'node:dns/promises'
import type { ProtectedRouteSnapshot } from './network-manager-routes.js'
import { findWireGuardManagementRouteConflicts } from './wireguard-route-safety.js'

const MAX_PROFILE_ADDRESSES = 8
const MAX_ALLOWED_IPS = 32
const CIDR_PREFIX_PATTERN = /^(0|[1-9][0-9]{0,2})$/
const INTERFACE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/
const PUBLIC_KEY_PATTERN = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/
const DNS_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/

export interface HostWireGuardProfileCandidate {
  interfaceName: string
  addresses: string[]
  peerPublicKey: string
  endpoint: { host: string; port: number }
  allowedIps: string[]
  persistentKeepaliveSeconds?: number
}

export type HostWireGuardProfileValidation =
  | { success: true; data: HostWireGuardProfileCandidate }
  | { success: false; errors: Array<{ field: string; code: string }> }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCidr(value: string): boolean {
  const parts = value.split('/')
  if (parts.length !== 2) return false
  const address = parts[0]!
  const prefixText = parts[1]!
  const version = isIP(address)
  if (version === 0 || !CIDR_PREFIX_PATTERN.test(prefixText)) return false
  const prefix = Number(prefixText)
  return prefix <= (version === 4 ? 32 : 128)
}

function isEndpointHost(value: string): boolean {
  if (value.length > 253 || value.length === 0 || value.includes('%')) return false
  if (isIP(value) !== 0) return true
  return value.split('.').every(label =>
    label.length >= 1 && label.length <= 63 && DNS_LABEL_PATTERN.test(label),
  )
}

function isWireGuardPublicKey(value: string): boolean {
  if (!PUBLIC_KEY_PATTERN.test(value)) return false
  const decoded = Buffer.from(value, 'base64')
  return decoded.length === 32
    && decoded.toString('base64') === value
    && decoded.some(byte => byte !== 0)
}

function addError(errors: Array<{ field: string; code: string }>, field: string, code = 'invalid-value'): void {
  if (!errors.some(error => error.field === field && error.code === code)) errors.push({ field, code })
}

function validateStringArray(
  value: unknown,
  field: string,
  min: number,
  max: number,
  errors: Array<{ field: string; code: string }>,
  options: { cidr?: boolean; rejectDefaultRoutes?: boolean; minimumPrefix?: number; duplicateCode: string },
): string[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    addError(errors, field)
    return null
  }

  const values = [...value]
  let valid = true
  for (let index = 0; index < values.length; index += 1) {
    const item = values[index]
    if (typeof item !== 'string' || (options.cidr && (item.length > 64 || !isCidr(item)))) {
      addError(errors, `${field}.${index}`)
      valid = false
    } else if (options.rejectDefaultRoutes && item.endsWith('/0')) {
      addError(errors, `${field}.${index}`, 'default-route-not-supported')
      valid = false
    } else if (options.minimumPrefix !== undefined && Number(item.slice(item.lastIndexOf('/') + 1)) < options.minimumPrefix) {
      addError(errors, `${field}.${index}`, 'route-too-broad')
      valid = false
    }
  }

  const strings = values.filter((item): item is string => typeof item === 'string')
  if (new Set(strings).size !== strings.length) {
    addError(errors, field, options.duplicateCode)
    valid = false
  }
  return valid ? strings : null
}

function validateEndpoint(value: unknown, errors: Array<{ field: string; code: string }>): HostWireGuardProfileCandidate['endpoint'] | null {
  if (!isRecord(value)) {
    addError(errors, 'endpoint')
    return null
  }

  for (const key of Object.keys(value)) {
    if (key !== 'host' && key !== 'port') addError(errors, 'endpoint', 'unknown-field')
  }

  const host = value.host
  const port = value.port
  let valid = true
  if (typeof host !== 'string' || host.length > 253 || !isEndpointHost(host)) {
    addError(errors, 'endpoint.host', 'invalid-endpoint-host')
    valid = false
  }
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    addError(errors, 'endpoint.port')
    valid = false
  }
  return valid ? { host: host as string, port: port as number } : null
}

/**
 * Applies the WG-1 allowlist and then checks peer routes against the live
 * management subnet, gateway/host routes and WireGuard endpoint routes.
 * Missing or malformed protection context fails closed.
 */
export function validateHostWireGuardProfileWithManagementRoutes(
  value: unknown,
  protectedRoutes: readonly string[],
): HostWireGuardProfileValidation {
  const validation = validateHostWireGuardProfile(value)
  if (!validation.success) return validation

  try {
    const conflicts = findWireGuardManagementRouteConflicts(validation.data.allowedIps, protectedRoutes)
    const indexes = [...new Set(conflicts.map(conflict => conflict.allowedIpIndex))]
    if (indexes.length === 0) return validation
    return {
      success: false,
      errors: indexes.map(index => ({ field: `allowedIps.${index}`, code: 'management-route-overlap' })),
    }
  } catch {
    return { success: false, errors: [{ field: 'managementPath', code: 'management-route-unavailable' }] }
  }
}

/**
 * Independent host-agent validation for the local-socket trust boundary.
 * It accepts only the secret-free WG-1 allowlist and never returns input values.
 */
export function validateHostWireGuardProfile(value: unknown): HostWireGuardProfileValidation {
  try {
    if (!isRecord(value)) return { success: false, errors: [{ field: 'profile', code: 'invalid-value' }] }

    const errors: Array<{ field: string; code: string }> = []
    const allowedKeys = new Set([
      'interfaceName', 'addresses', 'peerPublicKey', 'endpoint', 'allowedIps', 'persistentKeepaliveSeconds',
    ])
    for (const key of Object.keys(value)) {
      if (!allowedKeys.has(key)) addError(errors, 'profile', 'unknown-field')
    }

    const interfaceName = value.interfaceName
    if (typeof interfaceName !== 'string' || interfaceName.length < 1 || interfaceName.length > 15
      || !INTERFACE_PATTERN.test(interfaceName) || interfaceName === '.' || interfaceName === '..') {
      addError(errors, 'interfaceName', 'invalid-interface')
    }

    const addresses = validateStringArray(value.addresses, 'addresses', 1, MAX_PROFILE_ADDRESSES, errors, {
      cidr: true,
      rejectDefaultRoutes: true,
      minimumPrefix: 6,
      duplicateCode: 'duplicate-interface-address',
    })

    const peerPublicKey = value.peerPublicKey
    if (typeof peerPublicKey !== 'string' || peerPublicKey.length !== 44 || !isWireGuardPublicKey(peerPublicKey)) {
      addError(errors, 'peerPublicKey', 'invalid-public-key')
    }

    const endpoint = validateEndpoint(value.endpoint, errors)
    const allowedIps = validateStringArray(value.allowedIps, 'allowedIps', 1, MAX_ALLOWED_IPS, errors, {
      cidr: true,
      rejectDefaultRoutes: true,
      minimumPrefix: 6,
      duplicateCode: 'duplicate-allowed-ip',
    })

    const keepalive = value.persistentKeepaliveSeconds
    if (keepalive !== undefined
      && (typeof keepalive !== 'number' || !Number.isInteger(keepalive) || keepalive < 0 || keepalive > 120)) {
      addError(errors, 'persistentKeepaliveSeconds')
    }

    if (errors.length > 0 || addresses === null || allowedIps === null || endpoint === null
      || typeof interfaceName !== 'string' || typeof peerPublicKey !== 'string') {
      return { success: false, errors }
    }

    const data: HostWireGuardProfileCandidate = {
      interfaceName,
      addresses,
      peerPublicKey,
      endpoint,
      allowedIps,
      ...(keepalive === undefined ? {} : { persistentKeepaliveSeconds: keepalive as number }),
    }
    return { success: true, data }
  } catch {
    // Malformed objects and hostile getters must never escape or echo supplied values.
    return { success: false, errors: [{ field: 'profile', code: 'invalid-value' }] }
  }
}


export interface ProtectedRouteReader {
  readProtectedRoutes(): Promise<ProtectedRouteSnapshot>
}

export type WireGuardEndpointLookup = (hostname: string) => Promise<Array<{ address: string; family: number }>>

/**
 * Live preflight: obtain a complete NetworkManager snapshot, resolve every
 * endpoint address and protect each endpoint host route before checking peer
 * AllowedIPs. The DNS result is intentionally not cached; activation must
 * repeat this check immediately before staging.
 */
export async function validateHostWireGuardProfileWithLiveManagementRoutes(
  value: unknown,
  routeReader: ProtectedRouteReader,
  resolveEndpoint: WireGuardEndpointLookup = async hostname => dnsLookup(hostname, { all: true, verbatim: true }),
): Promise<HostWireGuardProfileValidation> {
  const validation = validateHostWireGuardProfile(value)
  if (!validation.success) return validation

  try {
    const snapshot = await routeReader.readProtectedRoutes()
    if (!snapshot.available || snapshot.partial || snapshot.protectedRoutes.length < 1
      || snapshot.protectedRoutes.length > 512) {
      throw new Error('management-route-unavailable')
    }

    const endpointHost = validation.data.endpoint.host
    const resolved = isIP(endpointHost)
      ? [{ address: endpointHost, family: isIP(endpointHost) }]
      : await resolveEndpoint(endpointHost)
    if (!Array.isArray(resolved) || resolved.length < 1 || resolved.length > 16) {
      throw new Error('endpoint-resolution-unavailable')
    }

    const endpointRoutes = new Set<string>()
    for (const entry of resolved) {
      if (!entry || typeof entry.address !== 'string') throw new Error('invalid-endpoint-resolution')
      const family = isIP(entry.address)
      if (family === 4) endpointRoutes.add(`${entry.address}/32`)
      else if (family === 6) endpointRoutes.add(`${entry.address}/128`)
      else throw new Error('invalid-endpoint-resolution')
    }
    return validateHostWireGuardProfileWithManagementRoutes(
      value,
      [...snapshot.protectedRoutes, ...endpointRoutes],
    )
  } catch {
    return { success: false, errors: [{ field: 'managementPath', code: 'management-route-unavailable' }] }
  }
}
