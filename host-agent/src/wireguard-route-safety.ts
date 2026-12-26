import { isIP } from 'node:net'

interface IpRange {
  version: 4 | 6
  start: bigint
  end: bigint
}

export interface WireGuardRouteConflict {
  allowedIpIndex: number
  protectedRouteIndex: number
}

function parseIpv4(address: string): bigint | null {
  const parts = address.split('.')
  if (parts.length !== 4) return null
  let value = 0n
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    value = (value << 8n) | BigInt(octet)
  }
  return value
}

function parseIpv6(address: string): bigint | null {
  let normalized = address.toLowerCase()
  if (normalized.includes('.')) {
    const separator = normalized.lastIndexOf(':')
    if (separator < 0) return null
    const ipv4 = parseIpv4(normalized.slice(separator + 1))
    if (ipv4 === null) return null
    const high = ((ipv4 >> 16n) & 0xffffn).toString(16)
    const low = (ipv4 & 0xffffn).toString(16)
    normalized = `${normalized.slice(0, separator + 1)}${high}:${low}`
  }

  const compression = normalized.indexOf('::')
  let groups: string[]
  if (compression >= 0) {
    if (normalized.indexOf('::', compression + 2) >= 0) return null
    const left = normalized.slice(0, compression).split(':').filter(Boolean)
    const right = normalized.slice(compression + 2).split(':').filter(Boolean)
    const missing = 8 - left.length - right.length
    if (missing < 1) return null
    groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right]
  } else {
    groups = normalized.split(':')
  }

  if (groups.length !== 8 || groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return null
  return groups.reduce((result, group) => (result << 16n) | BigInt(`0x${group}`), 0n)
}

function parseCidrRange(value: string): IpRange | null {
  if (value.length > 64) return null
  const parts = value.split('/')
  if (parts.length !== 2) return null
  const address = parts[0]!
  const prefixText = parts[1]!
  const version = isIP(address)
  if (version !== 4 && version !== 6 || !/^(0|[1-9][0-9]{0,2})$/.test(prefixText)) return null

  const bits = version === 4 ? 32 : 128
  const prefix = Number(prefixText)
  if (prefix > bits) return null
  const addressValue = version === 4 ? parseIpv4(address) : parseIpv6(address)
  if (addressValue === null) return null

  const hostBits = BigInt(bits - prefix)
  const start = (addressValue >> hostBits) << hostBits
  const end = start + (1n << hostBits) - 1n
  return { version, start, end }
}

function overlaps(left: IpRange, right: IpRange): boolean {
  return left.version === right.version && left.start <= right.end && right.start <= left.end
}

/**
 * Returns index pairs only; route values are deliberately not echoed.
 * Callers must supply the live management subnet, gateway/host routes and
 * the WireGuard endpoint route as protected routes. Empty protection context
 * fails closed.
 */
export function findWireGuardManagementRouteConflicts(
  allowedIps: readonly string[],
  protectedRoutes: readonly string[],
): WireGuardRouteConflict[] {
  if (!Array.isArray(allowedIps) || allowedIps.length < 1 || allowedIps.length > 32
    || !Array.isArray(protectedRoutes) || protectedRoutes.length < 1 || protectedRoutes.length > 128) {
    throw new Error('management-route-context-required')
  }

  const allowedRanges = [...allowedIps].map(value => {
    if (typeof value !== 'string') throw new Error('invalid-allowed-route')
    const range = parseCidrRange(value)
    if (!range) throw new Error('invalid-allowed-route')
    return range
  })
  const protectedRanges = [...protectedRoutes].map(value => {
    if (typeof value !== 'string') throw new Error('invalid-protected-management-route')
    const range = parseCidrRange(value)
    if (!range) throw new Error('invalid-protected-management-route')
    return range
  })

  const conflicts: WireGuardRouteConflict[] = []
  for (let allowedIpIndex = 0; allowedIpIndex < allowedRanges.length; allowedIpIndex += 1) {
    for (let protectedRouteIndex = 0; protectedRouteIndex < protectedRanges.length; protectedRouteIndex += 1) {
      if (overlaps(allowedRanges[allowedIpIndex]!, protectedRanges[protectedRouteIndex]!)) {
        conflicts.push({ allowedIpIndex, protectedRouteIndex })
      }
    }
  }
  return conflicts
}
