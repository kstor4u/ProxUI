export type HisVersionSourceKind = 'his-manifest' | 'github-release' | 'oci-registry' | 'apt-package' | 'service-probe'

export type HisVersionSourceAllowlist = {
  githubRepositories: string[]
  registryHosts: string[]
  aptPackages: string[]
  serviceIds: string[]
}

export type HisVersionSourcePolicyInput = {
  serviceId: string
  sourceKind: HisVersionSourceKind
  sourceId: string
  enabled?: boolean
  maxAgeSeconds?: number
}

function safeIdentifier(value: string): boolean {
  return value.length > 0 && value.length <= 200 && !/[\s?#\\]/.test(value) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)
}

/** Validate identifiers against server-owned allowlists; user input never supplies a fetch URL. */
export function validateHisVersionSourceIdentity(
  sourceKind: HisVersionSourceKind,
  sourceId: string,
  allowlist: HisVersionSourceAllowlist,
): boolean {
  if (!safeIdentifier(sourceId)) return false
  switch (sourceKind) {
    case 'his-manifest':
      return sourceId === 'his-installer'
    case 'github-release':
      return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(sourceId)
        && allowlist.githubRepositories.includes(sourceId)
    case 'oci-registry': {
      const slash = sourceId.indexOf('/')
      if (slash < 1) return false
      const host = sourceId.slice(0, slash).toLowerCase()
      const image = sourceId.slice(slash + 1)
      return allowlist.registryHosts.map((item) => item.toLowerCase()).includes(host)
        && /^[a-z0-9]+(?:[._/-][a-z0-9]+)*(?::[A-Za-z0-9_.-]{1,128})?$/.test(image)
    }
    case 'apt-package':
      return /^[a-z0-9][a-z0-9+.-]{0,127}$/.test(sourceId) && allowlist.aptPackages.includes(sourceId)
    case 'service-probe':
      return /^[a-z0-9][a-z0-9-]{0,63}$/.test(sourceId) && allowlist.serviceIds.includes(sourceId)
  }
}

export function buildHisVersionSourcePolicy(
  input: HisVersionSourcePolicyInput,
  allowlist: HisVersionSourceAllowlist,
) {
  const maxAgeSeconds = input.maxAgeSeconds ?? 86400
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(input.serviceId)
    || !validateHisVersionSourceIdentity(input.sourceKind, input.sourceId, allowlist)
    || !Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 300 || maxAgeSeconds > 2592000) {
    throw new Error('Version source is not allowed or has an invalid freshness policy')
  }
  return {
    serviceId: input.serviceId,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    enabled: input.enabled ?? false,
    maxAgeSeconds,
  }
}
