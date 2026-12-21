import { Router } from 'express'
import { ServerConnection } from '../models/ServerConnection.js'
import { decryptSecret } from '../services/security/crypto.js'
import { ProxmoxApiError, ProxmoxClient, type ProxmoxGuest, type ProxmoxNode } from '../services/proxmox/client.js'
import { mapWithConcurrency } from '../services/proxmox/overview.js'
import { isCompleteProxmoxNodeInventory, reconcileHisInventory, type HisProxmoxGuest, type HisProxmoxServerInventory } from '../services/his/inventory.js'
import { env } from '../config/env.js'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { hisServices } from '../services/his/catalog.js'
import { HisDependencyError } from '../services/his/dependencies.js'
import { simulateHisInstallSelection } from '../services/his/simulation.js'
import { listHisRuntimeEntries } from '../services/his/runtime-registry.js'
import { findDuplicateHisRuntimeInstances, resolveHisRuntimeState } from '../services/his/runtime.js'
import {
  getHisAgentStatus,
  getHisStatusJob,
  HisAgentClientError,
  hisStatusServiceIdSchema,
  submitHisStatusJob,
} from '../services/his/client.js'

export const hisRouter = Router()
hisRouter.use(requireAuth)

const hisSimulationSchema = z.object({
  selected: z.array(z.string().min(1).max(64)).min(1).max(50),
  options: z.object({
    mapsAuth: z.enum(['none', 'basic', 'authelia', 'auto']).optional(),
    authEnabled: z.boolean().optional(),
    dnsEnabled: z.boolean().optional(),
    dnsForWireguard: z.boolean().optional(),
  }).strict().optional(),
}).strict()

// Preview only: authenticated users may plan, but no operation is queued or run.
hisRouter.post('/simulate', asyncHandler(async (req, res) => {
  const parsed = hisSimulationSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Paramètres de simulation HIS invalides.', issues: parsed.error.issues })
    return
  }

  try {
    const simulation = simulateHisInstallSelection(parsed.data.selected, parsed.data.options)
    res.setHeader('Cache-Control', 'no-store')
    res.json(simulation)
  } catch (error) {
    if (error instanceof HisDependencyError) {
      res.status(400).json({ error: error.message })
      return
    }
    throw error
  }
}))

// The catalogue stays descriptive. Only the read-only status API can be
// activated through mTLS; install/reconfigure/remove remain unavailable.
hisRouter.get('/services', asyncHandler(async (_req, res) => {
  const agent = await getHisAgentStatus()
  res.setHeader('Cache-Control', 'no-store')
  res.json({
    executionReady: false,
    executionMessage: 'Les opérations d’installation, configuration et suppression restent désactivées.',
    statusReady: agent.available,
    statusMessage: agent.available
      ? 'Agent HIS joignable en mTLS ; seules les sondes de statut sont autorisées.'
      : 'Agent HIS indisponible ou non configuré.',
    agent,
    services: hisServices,
  })
}))

// Runtime evidence is scoped to the authenticated owner. Guest, service and
// version states are resolved independently; no infrastructure state is inferred.
hisRouter.get('/runtime', asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) {
    res.status(401).json({ error: 'Authentification requise.' })
    return
  }
  const entries = await listHisRuntimeEntries(ownerId)
  const duplicateInstanceIds = findDuplicateHisRuntimeInstances(entries)
  res.setHeader('Cache-Control', 'no-store')
  res.json({
    generatedAt: new Date().toISOString(),
    entries: entries.map((entry) => ({
      ...entry,
      state: resolveHisRuntimeState(entry),
    })),
    duplicateInstanceIds,
  })
}))

/**
 * Read-only reconciliation between the HIS catalogue and Proxmox
 * guests. Guest presence is infrastructure evidence, not proof of
 * service installation, health, or version.
 */
hisRouter.get('/inventory', asyncHandler(async (req, res) => {
  const connections = await ServerConnection.find({ ownerId: req.session.userId })
    .sort({ createdAt: -1 })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')

  const servers = await mapWithConcurrency(connections, 3, async (connection): Promise<HisProxmoxServerInventory> => {
    const serverId = String(connection._id)
    const base = { id: serverId, name: connection.name, guests: [] as HisProxmoxGuest[] }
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

  const inventory = reconcileHisInventory(hisServices, servers)
  res.setHeader('Cache-Control', 'no-store')
  res.json(inventory)
}))

hisRouter.post('/services/:serviceId/status', requireAdmin, asyncHandler(async (req, res) => {
  const service = hisStatusServiceIdSchema.safeParse(req.params.serviceId)
  if (!service.success || (req.body !== undefined && (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length > 0))) {
    res.status(400).json({ error: 'Service ou paramètres de statut invalides.' })
    return
  }
  try {
    const job = await submitHisStatusJob(service.data)
    await recordAuditEvent(req, {
      action: 'his.status.request',
      targetType: 'service',
      targetId: service.data,
      targetLabel: service.data,
      details: { operation: 'status' },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(202).json({ job })
  } catch (error) {
    const status = error instanceof HisAgentClientError
      ? error.code === 'not_configured' ? 503 : error.code === 'rejected' ? 400 : 502
      : 502
    res.status(status).json({
      error: error instanceof HisAgentClientError ? error.message : 'Impossible de contacter l’agent HIS.',
    })
  }
}))

hisRouter.get('/jobs/:jobId', requireAdmin, asyncHandler(async (req, res) => {
  const query = z.object({ serviceId: hisStatusServiceIdSchema }).strict().safeParse(req.query)
  if (!z.string().uuid().safeParse(req.params.jobId).success || !query.success) {
    res.status(400).json({ error: 'Identifiant de tâche ou service HIS invalide.' })
    return
  }
  try {
    const job = await getHisStatusJob(req.params.jobId, query.data.serviceId)
    res.setHeader('Cache-Control', 'no-store')
    res.json({ job })
  } catch (error) {
    const status = error instanceof HisAgentClientError
      ? error.code === 'not_configured' ? 503 : error.code === 'rejected' ? 404 : 502
      : 502
    res.status(status).json({
      error: error instanceof HisAgentClientError ? error.message : 'Impossible de récupérer la tâche HIS.',
    })
  }
}))
