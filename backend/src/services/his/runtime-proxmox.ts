import type { HisProxmoxServerInventory } from './inventory.js'
import type { HisRuntimeRegistryEntry } from './runtime.js'

/**
 * Attach only explicit Proxmox guest evidence to the guest dimension.
 * Service health and version observations are intentionally untouched.
 *
 * A positive match is useful even in a partial inventory. Absence is never
 * converted to stopped: partial/offline inventories cannot prove absence,
 * and the registry has no "absent" guest state.
 */
export function applyProxmoxGuestObservation(
  entry: HisRuntimeRegistryEntry,
  servers: HisProxmoxServerInventory[],
  observedAt = new Date().toISOString(),
): HisRuntimeRegistryEntry {
  const matchingServers = servers.filter((server) => server.id === entry.guest.serverId)
  if (matchingServers.length !== 1) return entry

  const server = matchingServers[0]
  const matches = server.guests.filter((guest) =>
    guest.serverId === entry.guest.serverId &&
    guest.type === entry.guest.type &&
    guest.vmid === entry.guest.id,
  )
  if (matches.length !== 1) return entry

  const state = matches[0].status === 'running'
    ? 'running'
    : matches[0].status === 'stopped'
      ? 'stopped'
      : 'unknown'

  return {
    ...entry,
    observations: {
      ...entry.observations,
      guest: {
        state,
        observedAt,
        maxAgeSeconds: 120,
      },
    },
  }
}

/** Apply Proxmox evidence to a list without changing service/version data. */
export function applyProxmoxGuestObservations(
  entries: HisRuntimeRegistryEntry[],
  servers: HisProxmoxServerInventory[],
  observedAt = new Date().toISOString(),
): HisRuntimeRegistryEntry[] {
  return entries.map((entry) => applyProxmoxGuestObservation(entry, servers, observedAt))
}

/**
 * Resolve the Proxmox node for an exact runtime identity.
 * Ambiguous or incomplete inventories deliberately return undefined.
 */
export function findExactProxmoxGuestNode(
  entry: HisRuntimeRegistryEntry,
  servers: HisProxmoxServerInventory[],
): string | undefined {
  const matchingServers = servers.filter((server) => server.id === entry.guest.serverId)
  if (matchingServers.length !== 1) return undefined
  const matches = matchingServers[0].guests.filter((guest) =>
    guest.serverId === entry.guest.serverId &&
    guest.type === entry.guest.type &&
    guest.vmid === entry.guest.id,
  )
  return matches.length === 1 ? matches[0].node : undefined
}
