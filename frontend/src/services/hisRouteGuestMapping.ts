export type HisRouteGuestMappingInput = {
  serviceId: string | null
  inventoryCoverage: 'complete' | 'partial' | 'unavailable'
  service?: {
    state: 'present' | 'multiple' | 'absent' | 'unknown' | 'host-present' | 'host-absent' | 'untracked'
    matches: Array<{ serverId: string; serverName: string; node: string; type: 'ct' | 'vm'; vmid: number }>
  }
}

export type HisRouteGuestMapping = {
  status: 'unassigned' | 'matched' | 'ambiguous' | 'absent' | 'unknown'
  guests: HisRouteGuestMappingInput['service'] extends infer _T
    ? Array<{ serverId: string; serverName: string; node: string; type: 'ct' | 'vm'; vmid: number }>
    : never
}

/** Resolve a SWAG route owner only when the complete Proxmox inventory proves one exact guest. */
export function buildHisRouteGuestMapping(input: HisRouteGuestMappingInput): HisRouteGuestMapping {
  if (!input.serviceId) return { status: 'unassigned', guests: [] }
  const matches = input.service?.matches ?? []
  if (input.service?.state === 'multiple' || matches.length > 1) {
    return { status: 'ambiguous', guests: matches.map((match) => ({ ...match })) }
  }
  if (input.inventoryCoverage !== 'complete' || !input.service) {
    return { status: 'unknown', guests: matches.map((match) => ({ ...match })) }
  }
  if (input.service.state === 'absent') return { status: 'absent', guests: [] }
  if (input.service.state === 'present' && matches.length === 1) {
    return { status: 'matched', guests: matches.map((match) => ({ ...match })) }
  }
  return { status: 'unknown', guests: matches.map((match) => ({ ...match })) }
}
