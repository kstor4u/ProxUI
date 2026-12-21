import { ServerConnection } from '../../models/ServerConnection.js'
import { decryptSecret } from '../security/crypto.js'
import { ProxmoxApiError, ProxmoxClient, type ProxmoxGuest, type ProxmoxNode } from '../proxmox/client.js'
import { mapWithConcurrency } from '../proxmox/overview.js'
import { isCompleteProxmoxNodeInventory, type HisProxmoxGuest, type HisProxmoxServerInventory } from './inventory.js'
import { env } from '../../config/env.js'

/** Fetch owner-scoped Proxmox guest evidence. Partial and offline servers remain explicit. */
export async function fetchHisProxmoxServerInventories(ownerId: string): Promise<HisProxmoxServerInventory[]> {
  const connections = await ServerConnection.find({ ownerId: ownerId })
    .sort({ createdAt: -1 })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')

  const servers = await mapWithConcurrency(connections, 3, async (connection): Promise<HisProxmoxServerInventory> => {
    const serverId = String(connection._id)
    const observedAt = new Date().toISOString()
    const base = { id: serverId, name: connection.name, guests: [] as HisProxmoxGuest[], observedAt }
    try {
      const tokenSecret = decryptSecret({
        ciphertext: connection.encryptedTokenSecret,
        iv: connection.encryptionIv,
        authTag: connection.encryptionAuthTag,
      })
      const client = new ProxmoxClient({
        baseUrl: connection.baseUrl,
        username: connection.username,
        tokenId: connection.tokenId,
        tokenSecret,
      }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
      const nodes = await client.getNodes()
      if (!Array.isArray(nodes)) throw new ProxmoxApiError('Inventaire des nœuds Proxmox invalide.')

      const nodeResults = await mapWithConcurrency(nodes, 4, async (node: ProxmoxNode) => {
        if (!node || typeof node.node !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(node.node) || node.status !== 'online') {
          return { complete: false, guests: [] as HisProxmoxGuest[] }
        }
        const [qemuResult, lxcResult] = await Promise.allSettled([
          client.getNodeQemu(node.node),
          client.getNodeLxc(node.node),
        ])
        let complete = qemuResult.status === 'fulfilled' && Array.isArray(qemuResult.value) &&
          lxcResult.status === 'fulfilled' && Array.isArray(lxcResult.value)
        const guests: HisProxmoxGuest[] = []
        const addGuests = (items: ProxmoxGuest[], type: 'vm' | 'ct') => {
          for (const guest of items) {
            if (!guest || !Number.isSafeInteger(guest.vmid) || guest.vmid < 100 ||
                typeof guest.status !== 'string' || guest.status.length > 32 ||
                (guest.name !== undefined && (typeof guest.name !== 'string' || guest.name.length > 128))) {
              complete = false
              continue
            }
            guests.push({
              serverId,
              serverName: connection.name,
              node: node.node,
              type,
              vmid: guest.vmid,
              status: guest.status,
              ...(guest.name ? { name: guest.name } : {}),
            })
          }
        }
        if (qemuResult.status === 'fulfilled' && Array.isArray(qemuResult.value)) addGuests(qemuResult.value, 'vm')
        if (lxcResult.status === 'fulfilled' && Array.isArray(lxcResult.value)) addGuests(lxcResult.value, 'ct')
        return { complete, guests }
      })

      const complete = isCompleteProxmoxNodeInventory(
        nodes.length,
        nodeResults.map((result) => result.complete),
      )
      return {
        ...base,
        status: complete ? 'online' : 'partial',
        expectedNodes: nodes.length,
        queriedNodes: nodeResults.filter((result) => result.complete).length,
        guests: nodeResults.flatMap((result) => result.guests),
        ...(!complete ? { error: 'Certaines machines ou listes de nœuds sont indisponibles, ou aucun nœud n’a été retourné.' } : {}),
      }
    } catch {
      return {
        ...base,
        status: 'offline',
        error: 'Inventaire Proxmox indisponible pour ce serveur.',
      }
    }
  })
  return servers
}
