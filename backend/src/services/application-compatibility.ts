export type ApplicationCompatibilityState = 'compatible' | 'incompatible' | 'unknown' | 'unsupported'
export type ApplicationCompatibilityCheck = {
  code: 'proxmox-version' | 'architecture' | 'guest-type' | 'storage-types' | 'network-bridges'
  state: ApplicationCompatibilityState
  summary: string
}

export type ApplicationCompatibilityInput = {
  requirements: {
    minProxmoxVersion?: string
    maxProxmoxVersionExclusive?: string
    architectures: string[]
    guestTypes: string[]
    requiredStorageTypes?: string[]
    requiredBridges?: string[]
  }
  environment: {
    proxmoxVersion?: string
    architecture?: string
    guestType?: string
    availableStorageTypes?: string[]
    availableBridges?: string[]
  }
}

function parseVersion(value: string) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value)
  if (!match) return null
  const parts = match.slice(1).map(Number)
  return parts.every(Number.isSafeInteger) ? parts : null
}

function compareVersion(left: number[], right: number[]) {
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index]! < right[index]! ? -1 : 1
  }
  return 0
}

/** Pure compatibility evaluation; missing inventory stays unknown and no remote probe is performed. */
export function evaluateApplicationCompatibility(input: ApplicationCompatibilityInput) {
  const checks: ApplicationCompatibilityCheck[] = []
  const { requirements, environment } = input

  if (!requirements.minProxmoxVersion && !requirements.maxProxmoxVersionExclusive) {
    checks.push({ code: 'proxmox-version', state: 'unknown', summary: 'No Proxmox version range is declared by this catalog entry.' })
  } else if (!environment.proxmoxVersion) {
    checks.push({ code: 'proxmox-version', state: 'unknown', summary: 'Target Proxmox version is not known.' })
  } else {
    const current = parseVersion(environment.proxmoxVersion)
    const minimum = requirements.minProxmoxVersion ? parseVersion(requirements.minProxmoxVersion) : undefined
    const maximum = requirements.maxProxmoxVersionExclusive ? parseVersion(requirements.maxProxmoxVersionExclusive) : undefined
    if (!current || (requirements.minProxmoxVersion && !minimum) || (requirements.maxProxmoxVersionExclusive && !maximum)
      || (minimum && maximum && compareVersion(minimum, maximum) >= 0)) {
      checks.push({ code: 'proxmox-version', state: 'unsupported', summary: 'Proxmox version or catalog range uses an unsupported format.' })
    } else if ((minimum && compareVersion(current, minimum) < 0) || (maximum && compareVersion(current, maximum) >= 0)) {
      checks.push({ code: 'proxmox-version', state: 'incompatible', summary: 'Target Proxmox version is outside the declared supported range.' })
    } else {
      checks.push({ code: 'proxmox-version', state: 'compatible', summary: 'Target Proxmox version satisfies the declared range.' })
    }
  }

  checks.push({
    code: 'architecture',
    state: !environment.architecture ? 'unknown'
      : requirements.architectures.includes(environment.architecture) ? 'compatible' : 'incompatible',
    summary: !environment.architecture ? 'Target architecture is unknown.'
      : requirements.architectures.includes(environment.architecture) ? 'Target architecture is supported.'
        : 'Target architecture is not supported by this application.',
  })
  checks.push({
    code: 'guest-type',
    state: !environment.guestType ? 'unknown'
      : requirements.guestTypes.includes(environment.guestType) ? 'compatible' : 'incompatible',
    summary: !environment.guestType ? 'Target guest type is unknown.'
      : requirements.guestTypes.includes(environment.guestType) ? 'Target guest type is supported.'
        : 'Target guest type is not supported by this application.',
  })

  const storage = requirements.requiredStorageTypes ?? []
  checks.push({
    code: 'storage-types',
    state: !storage.length ? 'compatible'
      : !environment.availableStorageTypes ? 'unknown'
        : storage.every((item) => environment.availableStorageTypes!.includes(item)) ? 'compatible' : 'incompatible',
    summary: !storage.length ? 'No specific storage type is required.'
      : !environment.availableStorageTypes ? 'Target storage capabilities are unknown.'
        : storage.every((item) => environment.availableStorageTypes!.includes(item))
          ? 'All required storage types are available.' : 'One or more required storage types are unavailable.',
  })

  const bridges = requirements.requiredBridges ?? []
  checks.push({
    code: 'network-bridges',
    state: !bridges.length ? 'compatible'
      : !environment.availableBridges ? 'unknown'
        : bridges.every((item) => environment.availableBridges!.includes(item)) ? 'compatible' : 'incompatible',
    summary: !bridges.length ? 'No specific network bridge is required.'
      : !environment.availableBridges ? 'Target network bridge inventory is unknown.'
        : bridges.every((item) => environment.availableBridges!.includes(item))
          ? 'All required network bridges are available.' : 'One or more required network bridges are unavailable.',
  })

  const states = checks.map((check) => check.state)
  const status: ApplicationCompatibilityState = states.includes('unsupported') ? 'unsupported'
    : states.includes('incompatible') ? 'incompatible'
      : states.includes('unknown') ? 'unknown' : 'compatible'
  return { status, checks, executionAvailable: false as const }
}
