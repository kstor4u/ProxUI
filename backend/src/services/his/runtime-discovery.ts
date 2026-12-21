import type { HisService } from './catalog.js'
import type { HisProxmoxServerInventory } from './inventory.js'
import type { HisRuntimeRegistryEntry } from './runtime.js'

export type HisEmbeddedDiscoveryState =
  | 'observed'
  | 'host-present-unverified'
  | 'host-absent'
  | 'unknown'
  | 'ambiguous'
  | 'orphaned'

export interface HisEmbeddedDiscovery {
  serviceId: string
  name: string
  parentServiceId?: string
  serverId: string
  serverName: string
  guestId: number
  guestType?: 'ct' | 'vm'
  parentInstanceId?: string
  componentInstanceId?: string
  state: HisEmbeddedDiscoveryState
  explanation: string
}

/**
 * Reconcile embedded catalogue entries against explicit parent guest evidence
 * and explicitly registered embedded runtime entries. Never synthesizes a
 * component instance merely because its parent VM/CT exists.
 */
export function discoverEmbeddedHisComponents(
  catalogue: HisService[],
  entries: HisRuntimeRegistryEntry[],
  servers: HisProxmoxServerInventory[],
): HisEmbeddedDiscovery[] {
  const embedded = catalogue.filter((service) => service.kind === 'embedded' && service.guestId !== undefined)
  const results: HisEmbeddedDiscovery[] = []

  for (const component of embedded) {
    const parent = catalogue.find((candidate) =>
      candidate.guestId === component.guestId &&
      (candidate.kind === 'ct' || candidate.kind === 'vm'),
    )
    for (const server of servers) {
      const guestMatches = server.guests.filter((guest) =>
        guest.serverId === server.id && guest.vmid === component.guestId &&
        (!parent || guest.type === parent.kind),
      )
      const parentEntries = entries.filter((entry) =>
        entry.relation === 'standalone' &&
        entry.serviceId === parent?.id &&
        entry.guest.serverId === server.id &&
        entry.guest.id === component.guestId &&
        (!parent || entry.guest.type === parent.kind),
      )
      const componentEntries = entries.filter((entry) =>
        entry.relation === 'embedded' &&
        entry.serviceId === component.id &&
        entry.guest.serverId === server.id &&
        entry.guest.id === component.guestId,
      )

      const parentInstance = parentEntries.length === 1 ? parentEntries[0] : undefined
      const validComponentEntries = parentInstance
        ? componentEntries.filter((entry) => entry.parentInstanceId === parentInstance.instanceId)
        : []
      const state: HisEmbeddedDiscoveryState = parentEntries.length > 1 || componentEntries.length > 1 || guestMatches.length > 1
        ? 'ambiguous'
        : componentEntries.length > 0 && (!parentInstance || validComponentEntries.length !== 1)
          ? 'orphaned'
          : parent && guestMatches.length === 1 && parentInstance && validComponentEntries.length === 1
            ? 'observed'
            : guestMatches.length > 0
              ? 'host-present-unverified'
              : server.status === 'online'
                ? 'host-absent'
                : 'unknown'

      results.push({
        serviceId: component.id,
        name: component.name,
        ...(parent ? { parentServiceId: parent.id, guestType: parent.kind as 'ct' | 'vm' } : {}),
        serverId: server.id,
        serverName: server.name,
        guestId: component.guestId!,
        ...(parentInstance ? { parentInstanceId: parentInstance.instanceId } : {}),
        ...(validComponentEntries.length === 1 ? { componentInstanceId: validComponentEntries[0].instanceId } : {}),
        state,
        explanation: state === 'observed'
          ? 'Composant explicitement déclaré dans le registre runtime et rattaché à son instance parente.'
          : state === 'host-present-unverified'
            ? 'Machine parente présente ; aucun enregistrement explicite ne confirme le composant intégré.'
            : state === 'host-absent'
              ? 'Machine parente absente de cet inventaire complet ; aucune conclusion sur les autres serveurs.'
              : state === 'ambiguous'
                ? 'Plusieurs correspondances existent ; aucune instance n’est sélectionnée automatiquement.'
                : state === 'orphaned'
                  ? 'Entrée composant présente sans instance parente unique correspondante.'
                  : 'Inventaire incomplet ou indisponible : présence du composant non déterminée.',
      })
    }
  }
  return results
}
