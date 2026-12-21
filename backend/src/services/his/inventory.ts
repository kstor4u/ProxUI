import type { HisService } from './catalog.js'

export interface HisProxmoxGuest {
  serverId: string
  serverName: string
  node: string
  type: 'ct' | 'vm'
  vmid: number
  name?: string
  status: string
}

export interface HisProxmoxServerInventory {
  id: string
  name: string
  status: 'online' | 'partial' | 'offline'
  guests: HisProxmoxGuest[]
  error?: string
  expectedNodes?: number
  queriedNodes?: number
  observedAt?: string
}

export type HisResourceState =
  | 'present'
  | 'multiple'
  | 'absent'
  | 'unknown'
  | 'host-present'
  | 'host-absent'
  | 'untracked'

export interface HisServiceInventory {
  serviceId: string
  state: HisResourceState
  guestId?: number
  guestType?: 'ct' | 'vm'
  matches: HisProxmoxGuest[]
  explanation: string
}

export interface HisProxmoxInventory {
  coverage: 'complete' | 'partial' | 'unavailable'
  servers: Array<{
    id: string
    name: string
    status: HisProxmoxServerInventory['status']
    guestCount: number
    error?: string
    expectedNodes?: number
    queriedNodes?: number
    observedAt?: string
  }>
  services: HisServiceInventory[]
  fetchedAt: string
}

/**
 * A server inventory is complete only when at least one node was returned
 * and every returned node was queried successfully. An empty node list must
 * never be treated as proof that all catalogue guests are absent.
 */
export function isCompleteProxmoxNodeInventory(
  nodeCount: number,
  nodeCompleteness: boolean[],
): boolean {
  return Number.isSafeInteger(nodeCount) &&
    nodeCount > 0 &&
    nodeCompleteness.length === nodeCount &&
    nodeCompleteness.every(Boolean)
}

/**
 * Reconciles the static HIS catalogue with Proxmox guest inventory.
 *
 * A matching VM/CT proves only that the Proxmox guest exists. It does not
 * prove that the HIS service is installed, healthy, or up to date.
 */
export function reconcileHisInventory(
  catalogue: HisService[],
  servers: HisProxmoxServerInventory[],
  fetchedAt = new Date().toISOString(),
): HisProxmoxInventory {
  const coverage: HisProxmoxInventory['coverage'] = servers.length === 0
    ? 'unavailable'
    : servers.every((server) => server.status === 'online')
      ? 'complete'
      : 'partial'

  const services = catalogue.map((service): HisServiceInventory => {
    if (service.kind === 'dynamic' || service.kind === 'host' || service.guestId === undefined) {
      return {
        serviceId: service.id,
        state: 'untracked',
        matches: [],
        explanation: service.kind === 'dynamic'
          ? 'Identifiant attribué dynamiquement : rapprochement indisponible sans registre HIS.'
          : 'Aucun invité Proxmox fixe associé dans le catalogue.',
      }
    }

    const guestType = service.kind === 'embedded'
      ? catalogue.find((candidate) =>
          candidate.guestId === service.guestId && (candidate.kind === 'ct' || candidate.kind === 'vm'),
        )?.kind
      : service.kind

    if (guestType !== 'ct' && guestType !== 'vm') {
      return {
        serviceId: service.id,
        state: 'untracked',
        guestId: service.guestId,
        matches: [],
        explanation: 'Type de machine hôte non déterminé dans le catalogue HIS.',
      }
    }

    const matches = servers.flatMap((server) => server.guests).filter((guest) =>
      guest.vmid === service.guestId && guest.type === guestType,
    )

    if (service.kind === 'embedded') {
      return {
        serviceId: service.id,
        state: matches.length > 0 ? 'host-present' : coverage === 'complete' ? 'host-absent' : 'unknown',
        guestId: service.guestId,
        guestType,
        matches,
        explanation: matches.length > 0
          ? 'La machine hôte est présente ; la présence du composant intégré reste à vérifier dans HIS.'
          : coverage === 'complete'
            ? 'La machine hôte est absente de tous les inventaires Proxmox joignables.'
            : 'Inventaire incomplet : impossible de conclure sur la présence de la machine hôte.',
      }
    }

    return {
      serviceId: service.id,
      state: matches.length > 1 ? 'multiple' : matches.length === 1 ? 'present' : coverage === 'complete' ? 'absent' : 'unknown',
      guestId: service.guestId,
      guestType,
      matches,
      explanation: matches.length > 1
        ? 'Plusieurs invités correspondent à cet identifiant sur les serveurs enregistrés.'
        : matches.length === 1
          ? 'Invité Proxmox trouvé ; l’état du service HIS à l’intérieur de la machine n’est pas confirmé.'
          : coverage === 'complete'
            ? 'Aucun invité correspondant dans les inventaires Proxmox complets.'
            : 'Inventaire incomplet : impossible de conclure sur l’absence de cet invité.',
    }
  })

  return {
    coverage,
    servers: servers.map((server) => ({
      id: server.id,
      name: server.name,
      status: server.status,
      guestCount: server.guests.length,
      ...(server.error ? { error: server.error } : {}),
      ...(server.expectedNodes !== undefined ? { expectedNodes: server.expectedNodes } : {}),
      ...(server.queriedNodes !== undefined ? { queriedNodes: server.queriedNodes } : {}),
      ...(server.observedAt ? { observedAt: server.observedAt } : {}),
    })),
    services,
    fetchedAt,
  }
}
