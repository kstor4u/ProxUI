export type HisRouteCertificateMappingInput = {
  domain: string
  coverage: 'covered' | 'not_covered' | 'unknown'
  inventoryStatus: 'complete' | 'partial' | 'unavailable'
  certificates: Array<{ name: string; domains?: string[] }>
}

export type HisRouteCertificateMapping = {
  status: 'matched' | 'ambiguous' | 'not-covered' | 'unknown'
  certificates: Array<{ name: string; domains?: string[] }>
}

function normalizeDnsName(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, '')
}

/** A wildcard SAN matches exactly one DNS label; it never matches the apex or multiple labels. */
function sanMatches(domain: string, san: string): boolean {
  const host = normalizeDnsName(domain)
  const pattern = normalizeDnsName(san)
  if (!host || !pattern) return false
  if (!pattern.startsWith('*.')) return host === pattern
  const suffix = pattern.slice(2)
  if (!suffix || !host.endsWith(`.${suffix}`)) return false
  const prefix = host.slice(0, -(suffix.length + 1))
  return prefix.length > 0 && !prefix.includes('.')
}

/** Resolve a route to one certificate only when the inventory and SAN evidence are complete. */
export function buildHisRouteCertificateMapping(input: HisRouteCertificateMappingInput): HisRouteCertificateMapping {
  if (input.coverage === 'not_covered') return { status: 'not-covered', certificates: [] }
  if (input.coverage !== 'covered' || input.inventoryStatus !== 'complete') {
    return { status: 'unknown', certificates: [] }
  }
  if (!input.domain.trim() || input.certificates.some((certificate) => !certificate.domains?.length)) {
    return { status: 'unknown', certificates: [] }
  }
  const matches = input.certificates.filter((certificate) =>
    certificate.domains!.some((san) => sanMatches(input.domain, san)),
  )
  if (matches.length > 1) return { status: 'ambiguous', certificates: matches.map((item) => ({ ...item })) }
  if (matches.length === 1) return { status: 'matched', certificates: matches.map((item) => ({ ...item })) }
  // SAN lists are intentionally bounded by the probe; no match is therefore insufficient evidence, not proof of mismatch.
  return { status: 'unknown', certificates: [] }
}
