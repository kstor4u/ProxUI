/**
 * Read-only "node -> guest -> service" view. Only exact identities are joined
 * (server, guest type, guest id): nothing is inferred between guests, and the
 * presence of a guest is never reported as the health of its services.
 */
export type HisTopologyFreshness = 'fresh' | 'stale' | 'unknown'
type GuestType = 'ct' | 'vm'

export type HisTopologyMatch = { serverId: string; serverName: string; node: string; type: GuestType; vmid: number; name?: string; status: string }
export type HisTopologyRuntimeEntry = {
  serviceId: string
  instanceId: string
  guest: { serverId: string; type: GuestType; id: number; node?: string }
  state: {
    service: { state: string; freshness: HisTopologyFreshness }
    version: { value?: string; freshness: HisTopologyFreshness }
  }
}

export type HisTopologyService = {
  key: string
  serviceId: string
  health?: { state: string; freshness: HisTopologyFreshness }
  version?: { value?: string; freshness: HisTopologyFreshness }
}
export type HisTopologyGuest = { key: string; type: GuestType; vmid: number; name?: string; status: string; services: HisTopologyService[] }
export type HisTopologyNode = { key: string; serverName: string; node: string; guests: HisTopologyGuest[] }
export type HisTopology = { nodes: HisTopologyNode[]; unplaced: HisTopologyRuntimeEntry[] }

export function buildHisTopology(
  services: Array<{ serviceId: string; matches: HisTopologyMatch[] }>,
  entries: HisTopologyRuntimeEntry[],
  serverNames: Record<string, string> = {},
): HisTopology {
  const nodes = new Map<string, HisTopologyNode>()
  const guests = new Map<string, HisTopologyGuest>()
  const guestKey = (serverId: string, type: GuestType, vmid: number) => `${serverId}\u0000${type}\u0000${vmid}`

  function guestOn(serverId: string, serverName: string, node: string, type: GuestType, vmid: number, status: string, name?: string): HisTopologyGuest {
    const id = guestKey(serverId, type, vmid)
    let guest = guests.get(id)
    if (guest) return guest
    const nodeKey = `${serverId}\u0000${node}`
    let parent = nodes.get(nodeKey)
    if (!parent) {
      parent = { key: nodeKey, serverName, node, guests: [] }
      nodes.set(nodeKey, parent)
    }
    guest = { key: id, type, vmid, status, services: [], ...(name ? { name } : {}) }
    guests.set(id, guest)
    parent.guests.push(guest)
    return guest
  }

  for (const service of services) {
    for (const match of service.matches) {
      const guest = guestOn(match.serverId, match.serverName, match.node, match.type, match.vmid, match.status, match.name)
      if (!guest.services.some((item) => item.serviceId === service.serviceId)) {
        guest.services.push({ key: service.serviceId, serviceId: service.serviceId })
      }
    }
  }

  const unplaced: HisTopologyRuntimeEntry[] = []
  for (const entry of entries) {
    const { serverId, type, id, node } = entry.guest
    let guest = guests.get(guestKey(serverId, type, id))
    if (!guest && node) guest = guestOn(serverId, serverNames[serverId] ?? serverId, node, type, id, 'unknown')
    if (!guest) {
      unplaced.push(entry)
      continue
    }
    const observed: HisTopologyService = {
      key: entry.instanceId,
      serviceId: entry.serviceId,
      health: entry.state.service,
      version: entry.state.version,
    }
    // An observed instance replaces the bare presence row of the same service.
    const bare = guest.services.findIndex((item) => item.serviceId === entry.serviceId && !item.health)
    if (bare >= 0) guest.services.splice(bare, 1, observed)
    else guest.services.push(observed)
  }

  const sorted = [...nodes.values()].sort((a, b) => a.serverName.localeCompare(b.serverName) || a.node.localeCompare(b.node))
  for (const node of sorted) {
    node.guests.sort((a, b) => a.vmid - b.vmid)
    for (const guest of node.guests) guest.services.sort((a, b) => a.serviceId.localeCompare(b.serviceId) || a.key.localeCompare(b.key))
  }
  return { nodes: sorted, unplaced }
}
