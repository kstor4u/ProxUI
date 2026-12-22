export type HisRouteConsistencyInput = {
  domain: string
  serviceId: string | null
  dnsStatus: 'resolved' | 'unresolved' | 'unknown'
  guestMappingStatus: 'unassigned' | 'matched' | 'ambiguous' | 'absent' | 'unknown'
  certificateCoverage: 'covered' | 'not_covered' | 'unknown'
  certificateMappingStatus: 'matched' | 'ambiguous' | 'not-covered' | 'unknown'
}

export type HisRouteConsistencyFinding = {
  code: 'dns-unresolved' | 'dns-unknown' | 'route-unassigned' | 'guest-absent' | 'guest-ambiguous' | 'guest-unknown' | 'tls-not-covered' | 'tls-unknown' | 'tls-certificate-ambiguous' | 'tls-certificate-unknown'
  severity: 'error' | 'warning' | 'info'
  domain: string
}

/** Deterministic, read-only consistency findings. Unknown evidence is never promoted to a failure. */
export function buildHisRouteConsistencyFindings(input: HisRouteConsistencyInput): HisRouteConsistencyFinding[] {
  const findings: HisRouteConsistencyFinding[] = []
  const add = (code: HisRouteConsistencyFinding['code'], severity: HisRouteConsistencyFinding['severity']) => {
    findings.push({ code, severity, domain: input.domain })
  }

  if (input.dnsStatus === 'unresolved') add('dns-unresolved', 'error')
  else if (input.dnsStatus === 'unknown') add('dns-unknown', 'info')

  if (!input.serviceId || input.guestMappingStatus === 'unassigned') add('route-unassigned', 'warning')
  else if (input.guestMappingStatus === 'absent') add('guest-absent', 'error')
  else if (input.guestMappingStatus === 'ambiguous') add('guest-ambiguous', 'warning')
  else if (input.guestMappingStatus === 'unknown') add('guest-unknown', 'info')

  if (input.certificateCoverage === 'not_covered' || input.certificateMappingStatus === 'not-covered') {
    add('tls-not-covered', 'error')
  } else if (input.certificateCoverage === 'unknown' || input.certificateMappingStatus === 'unknown') {
    add('tls-unknown', 'info')
  } else if (input.certificateMappingStatus === 'ambiguous') {
    add('tls-certificate-ambiguous', 'warning')
  }

  return findings
}
