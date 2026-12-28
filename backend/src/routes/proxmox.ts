import { Router } from 'express'
import { buildProxmoxTaskSignals, feedHisAttention } from '../services/his/attention-feed.js'
import { isValidObjectId } from 'mongoose'
import { z } from 'zod'
import { env } from '../config/env.js'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { ServerConnection } from '../models/ServerConnection.js'
import { ProxmoxTask } from '../models/ProxmoxTask.js'
import { decryptSecret, encryptSecret } from '../services/security/crypto.js'
import { ProxmoxApiError, ProxmoxClient, type ProxmoxRrdTimeframe, type ProxmoxGuestType } from '../services/proxmox/client.js'
import { collectOptionalProxmoxData } from '../services/proxmox/http-error.js'
import { toPublicServerConnection } from '../services/proxmox/public-connection.js'
import { ProxmoxTargetError, validateProxmoxBaseUrl } from '../services/proxmox/target.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { requireProxmoxMutationGate } from '../services/proxmox/mutation-gate.js'
import { collectNodeOverview, mapWithConcurrency, summarizeOverviewServer } from '../services/proxmox/overview.js'
import { executeProxmoxMutation, getProxmoxMutationReceipt, ProxmoxIdempotencyError, recordProxmoxMutationReconciliation, listUnknownProxmoxMutationReceipts, type ProxmoxMutationReceipt } from '../services/proxmox/idempotency.js'
import type { AuditAction } from '../models/AuditLog.js'


function proxmoxUpstreamErrorStatus(error: unknown): number {
  return error instanceof ProxmoxApiError && error.status === 503 ? 503 : 502
}

function proxmoxMutationErrorStatus(error: unknown): number {
  const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 502
  if (status === 503) return 503
  return status >= 400 && status < 500 ? status : 502
}

export const proxmoxRouter = Router()
proxmoxRouter.use(requireAuth)
proxmoxRouter.use('/servers/:id/guests', requireProxmoxMutationGate)

const credentialsSchema = z.object({
  baseUrl: z.string().url().max(512),
  username: z.string().min(1).max(128),
  tokenId: z.string().min(1).max(128),
  tokenSecret: z.string().min(1).max(512),
}).strict()

const createSchema = credentialsSchema.extend({ name: z.string().trim().min(1).max(80) }).strict()

function publicGuestConfig(config: Record<string, unknown>, type: ProxmoxGuestType) {
  const qemuKeys = /^(name|cores|sockets|vcpus|memory|balloon|cpu|ostype|bios|machine|boot|bootdisk|onboot|agent|numa|scsihw|vga|tablet|hotplug|tags|efidisk0|tpmstate0|net\d+|ide\d+|sata\d+|scsi\d+|virtio\d+|serial\d+)$/
  const lxcKeys = /^(hostname|arch|ostype|cores|cpulimit|cpuunits|memory|swap|rootfs|unprivileged|features|onboot|tty|console|protection|tags|startup|nameserver|searchdomain|mp\d+|net\d+)$/
  const allowed = type === 'qemu' ? qemuKeys : lxcKeys
  return Object.fromEntries(Object.entries(config).filter(([key, value]) =>
    allowed.test(key) && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'),
  ).map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 2048) : value]))
}


function publicNodeNetwork(item: Record<string, unknown>) {
  const result: Record<string, string | number | boolean> = {}
  const fields = ['iface', 'type', 'active', 'autostart', 'bridge_ports', 'address', 'netmask', 'gateway', 'cidr', 'comments', 'method', 'method6', 'vlan_id', 'vlan_raw_device']
  for (const field of fields) {
    const value = item[field]
    if (typeof value === 'string') result[field] = value.slice(0, 256)
    else if (typeof value === 'number' && Number.isFinite(value)) result[field] = value
    else if (typeof value === 'boolean') result[field] = value
  }
  return result
}


proxmoxRouter.get('/servers', asyncHandler(async (req, res) => {
  const connections = await ServerConnection.find({ ownerId: req.session.userId })
    .sort({ createdAt: -1 }).lean()
  res.json({ servers: connections.map(toPublicServerConnection) })
}))

proxmoxRouter.get('/overview', asyncHandler(async (req, res) => {
  const connections = await ServerConnection.find({ ownerId: req.session.userId })
    .sort({ createdAt: -1 })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')

  const servers = await mapWithConcurrency(connections, 3, async (connection) => {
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
      const proxmoxNodes = await client.getNodes()
      if (!Array.isArray(proxmoxNodes)) throw new ProxmoxApiError('Réponse Proxmox invalide.')
      const nodes = await collectNodeOverview(client, proxmoxNodes, 4)
      connection.lastCheckedAt = new Date()
      connection.lastStatus = 'online'
      await connection.save()
      return summarizeOverviewServer({
        id: String(connection._id),
        name: connection.name,
        baseUrl: connection.baseUrl,
        nodes,
      })
    } catch (error) {
      connection.lastCheckedAt = new Date()
      connection.lastStatus = 'offline'
      await connection.save()
      return summarizeOverviewServer({
        id: String(connection._id),
        name: connection.name,
        baseUrl: connection.baseUrl,
        nodes: [],
        error: error instanceof ProxmoxApiError ? error.message : 'Impossible de récupérer les ressources Proxmox.',
      })
    }
  })

  res.setHeader('Cache-Control', 'no-store')
  res.json({ servers, fetchedAt: new Date().toISOString() })
}))

proxmoxRouter.post('/servers', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = createSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Informations du serveur invalides.' })
    return
  }

  let baseUrl: string
  try {
    baseUrl = validateProxmoxBaseUrl(parsed.data.baseUrl, env.PROXMOX_ALLOWED_CIDRS)
  } catch (error) {
    const message = error instanceof ProxmoxTargetError ? error.message : 'Destination Proxmox invalide.'
    res.status(400).json({ error: message })
    return
  }

  try {
    const encrypted = encryptSecret(parsed.data.tokenSecret)
    const connection = await ServerConnection.create({
      ownerId: req.session.userId,
      name: parsed.data.name,
      baseUrl,
      username: parsed.data.username,
      tokenId: parsed.data.tokenId,
      encryptedTokenSecret: encrypted.ciphertext,
      encryptionIv: encrypted.iv,
      encryptionAuthTag: encrypted.authTag,
    })
    await recordAuditEvent(req, { action: 'proxmox.server.create', targetType: 'server', targetId: String(connection._id), targetLabel: connection.name })
    res.status(201).json({ server: toPublicServerConnection(connection) })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
      res.status(409).json({ error: 'Ce serveur est déjà enregistré.' })
      return
    }
    res.status(500).json({ error: 'Impossible d’enregistrer le serveur.' })
  }
}))

proxmoxRouter.delete('/servers/:id', requireAdmin, asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) {
    res.status(400).json({ error: 'Identifiant invalide.' })
    return
  }
  const result = await ServerConnection.deleteOne({ _id: req.params.id, ownerId: req.session.userId })
  if (!result.deletedCount) {
    res.status(404).json({ error: 'Serveur introuvable.' })
    return
  }
  await recordAuditEvent(req, { action: 'proxmox.server.delete', targetType: 'server', targetId: req.params.id })
  res.status(204).end()
}))


proxmoxRouter.get('/servers/:id/resources', asyncHandler(async (req, res) => {
  const timeframeResult = z.enum(['hour', 'day', 'week', 'month', 'year']).safeParse(req.query.timeframe ?? 'hour')
  if (!timeframeResult.success) { res.status(400).json({ error: 'Période historique invalide.' }); return }
  const timeframe: ProxmoxRrdTimeframe = timeframeResult.data
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant invalide.' }); return }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId }).select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const nodes = await client.getNodes()
    const resources = await Promise.all(nodes.map(async (node) => {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(node.node)) throw new ProxmoxApiError('Proxmox a renvoyé un nom de nœud invalide.')
      const [details, qemu, lxc, storage, rrdResult] = await Promise.all([client.getNodeStatus(node.node), client.getNodeQemu(node.node), client.getNodeLxc(node.node), client.getNodeStorage(node.node), collectOptionalProxmoxData(client.getNodeRrdData(node.node, timeframe), [], 'Historique temporairement indisponible.')])
      return { ...node, details, qemu, lxc, storage, rrd: rrdResult.data, rrdError: rrdResult.error }
    }))
    connection.lastCheckedAt = new Date(); connection.lastStatus = 'online'; await connection.save()
    res.setHeader('Cache-Control', 'no-store'); res.json({ resources, fetchedAt: new Date().toISOString() })
  } catch (error) {
    connection.lastCheckedAt = new Date(); connection.lastStatus = 'offline'; await connection.save()
    const message = error instanceof ProxmoxApiError ? error.message : 'Impossible de récupérer les ressources Proxmox.'
    res.status(proxmoxUpstreamErrorStatus(error)).json({ error: message })
  }
}))


proxmoxRouter.get('/servers/:id/infrastructure', asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const nodes = await client.getNodes()
    const inventory = await mapWithConcurrency(nodes, 3, async (node) => {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(node.node)) throw new ProxmoxApiError('Proxmox a renvoyé un nom de nœud invalide.')
      const [storageResult, networkResult] = await Promise.allSettled([
        client.getNodeStorage(node.node),
        client.getNodeNetwork(node.node),
      ])
      const storage = storageResult.status === 'fulfilled' ? storageResult.value : []
      const network = networkResult.status === 'fulfilled'
        ? networkResult.value.filter(item => typeof item.iface === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(item.iface)).map(item => publicNodeNetwork(item as unknown as Record<string, unknown>))
        : []
      return {
        node: node.node,
        status: node.status,
        storage,
        network,
        storageError: storageResult.status === 'rejected' ? 'Inventaire du stockage indisponible sur ce nœud.' : undefined,
        networkError: networkResult.status === 'rejected' ? 'Configuration réseau indisponible sur ce nœud.' : undefined,
      }
    })
    connection.lastCheckedAt = new Date()
    connection.lastStatus = 'online'
    await connection.save()
    res.setHeader('Cache-Control', 'no-store')
    res.json({
      server: { id: String(connection._id), name: connection.name },
      nodes: inventory,
      partial: inventory.some(node => Boolean(node.storageError || node.networkError)),
      fetchedAt: new Date().toISOString(),
      readOnly: true,
    })
  } catch (error) {
    connection.lastCheckedAt = new Date()
    connection.lastStatus = 'offline'
    await connection.save()
    const message = error instanceof ProxmoxApiError ? error.message : 'Impossible de récupérer l’inventaire infrastructure Proxmox.'
    res.status(proxmoxUpstreamErrorStatus(error)).json({ error: message })
  }
}))

proxmoxRouter.post('/servers/:id/guests/:node/:type/:vmid/actions', requireAdmin, asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(req.params.node)) { res.status(400).json({ error: 'Identifiant de nœud invalide.' }); return }
  const guestTypeResult = z.enum(['qemu', 'lxc']).safeParse(req.params.type)
  if (!guestTypeResult.success) { res.status(400).json({ error: 'Type de machine invalide.' }); return }
  if (!/^[0-9]{1,10}$/.test(req.params.vmid) || !Number.isSafeInteger(Number(req.params.vmid)) || Number(req.params.vmid) < 100) {
    res.status(400).json({ error: 'Identifiant de machine invalide.' }); return
  }
  const actionResult = z.object({ action: z.enum(['start', 'shutdown', 'reboot']) }).strict().safeParse(req.body)
  if (!actionResult.success) { res.status(400).json({ error: 'Action de machine invalide.' }); return }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  const action = actionResult.data.action
  const auditAction: AuditAction = ({
    start: 'proxmox.guest.start',
    shutdown: 'proxmox.guest.shutdown',
    reboot: 'proxmox.guest.reboot',
  } as const)[action]
  const vmid = Number(req.params.vmid)
  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const execution = await executeProxmoxMutation({
      ownerId: String(req.session.userId),
      serverId: String(connection._id),
      route: 'POST /servers/:id/guests/:node/:type/:vmid/actions',
      operation: 'guest.' + action,
      target: { node: req.params.node, guestType: guestTypeResult.data, guestId: vmid },
    }, req.get('Idempotency-Key'), { action }, async () => {
      const taskId = await client.runGuestAction(req.params.node, guestTypeResult.data, vmid, action)
      if (typeof taskId !== 'string' || !/^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(taskId)) {
        throw new ProxmoxApiError('Proxmox a renvoyé un identifiant de tâche invalide.')
      }
      return { responseStatus: 202, taskId }
    })
    if (execution.kind === 'conflict') { res.status(409).json({ error: 'Cette clé d’idempotence est déjà liée à une autre mutation.' }); return }
    if (execution.kind === 'unknown') { res.status(409).json({ error: 'Résultat distant indéterminé : réconciliation requise.', operationId: execution.receipt.operationId, state: 'unknown' }); return }
    if (execution.kind === 'in_progress') { res.status(202).json({ accepted: false, inProgress: true, operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'replay' && execution.receipt.state === 'rejected') {
      res.status(execution.receipt.responseStatus ?? 409).json({ error: 'La tentative précédente a été rejetée.', operationId: execution.receipt.operationId }); return
    }
    const taskId = execution.receipt.taskId
    if (!taskId) throw new ProxmoxApiError('Le reçu de mutation ne contient pas de tâche.')
    let trackingWarning = execution.kind !== 'completed'
    if (execution.kind === 'completed') {
      try {
        await ProxmoxTask.create({
          notificationEligibleAt: new Date(),
          ownerId: req.session.userId,
          serverId: connection._id,
          node: req.params.node,
          taskId,
          guestType: guestTypeResult.data,
          vmid,
          action,
          status: 'running',
        })
      } catch {
        trackingWarning = true
      }
      await recordAuditEvent(req, {
        action: auditAction,
        targetType: 'guest',
        targetId: String(vmid),
        targetLabel: req.params.node + '/' + guestTypeResult.data + '/' + vmid,
        details: { serverId: String(connection._id), taskId, operationId: execution.receipt.operationId },
      })
    }
    res.status(execution.receipt.responseStatus ?? 202).json({ accepted: true, taskId, action, trackingWarning, operationId: execution.receipt.operationId })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Impossible d’exécuter cette action Proxmox.'
    res.status(proxmoxMutationErrorStatus(error)).json({ error: message })
  }
}))


proxmoxRouter.get('/servers/:id/mutations', requireAdmin, asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  const limit = z.coerce.number().int().min(1).max(100).safeParse(req.query.limit ?? 50)
  if (!limit.success) { res.status(400).json({ error: 'Limite de reçus invalide.' }); return }
  const receipts = await listUnknownProxmoxMutationReceipts(String(req.session.userId), req.params.id, limit.data)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ receipts })
}))

proxmoxRouter.get('/servers/:id/mutations/:operationId', asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.operationId)) {
    res.status(400).json({ error: 'Identifiant d’opération invalide.' }); return
  }
  const receipt = await getProxmoxMutationReceipt(String(req.session.userId), req.params.id, req.params.operationId)
  if (!receipt) { res.status(404).json({ error: 'Reçu de mutation introuvable.' }); return }
  res.setHeader('Cache-Control', 'no-store')
  res.json({ receipt })
}))

const mutationReconciliationSchema = z.object({
  effectState: z.enum(['verified_complete', 'verified_no_effect']),
  evidenceRef: z.string().url().max(512),
  evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  note: z.string().max(1000).optional(),
}).strict()

proxmoxRouter.post('/servers/:id/mutations/:operationId/reconciliation', requireAdmin, asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.operationId)) {
    res.status(400).json({ error: 'Identifiant d’opération invalide.' }); return
  }
  const parsed = mutationReconciliationSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Preuve de réconciliation invalide.' }); return }
  let receipt: ProxmoxMutationReceipt | null
  try {
    receipt = await recordProxmoxMutationReconciliation(
      String(req.session.userId),
      req.params.id,
      req.params.operationId,
      String(req.session.userId),
      parsed.data,
    )
  } catch (error) {
    if (error instanceof ProxmoxIdempotencyError) {
      res.status(error.status).json({ error: error.message })
      return
    }
    throw error
  }
  if (!receipt) { res.status(404).json({ error: 'Reçu de mutation introuvable.' }); return }
  await recordAuditEvent(req, {
    action: 'proxmox.mutation.reconcile',
    targetType: 'guest',
    targetId: req.params.operationId,
    details: { serverId: req.params.id, effectState: parsed.data.effectState, evidenceDigest: parsed.data.evidenceDigest },
  })
  res.setHeader('Cache-Control', 'no-store')
  res.status(201).json({ receipt, mutationDispatchAllowed: false })
}))

proxmoxRouter.get('/servers/:id/tasks', asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  const limitResult = z.coerce.number().int().min(1).max(50).safeParse(req.query.limit ?? 20)
  if (!limitResult.success) { res.status(400).json({ error: 'Limite de tâches invalide.' }); return }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId }).select('_id')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  const tasks = await ProxmoxTask.find({ serverId: connection._id, ownerId: req.session.userId })
    .sort({ createdAt: -1 }).limit(limitResult.data).select('taskId node guestType vmid action status exitStatus startedAt finishedAt createdAt').lean()
  res.setHeader('Cache-Control', 'no-store')
  res.json({ tasks })
}))

proxmoxRouter.get('/servers/:id/tasks/:taskId/status', asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  const taskId = req.params.taskId
  if (!/^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(taskId)) { res.status(400).json({ error: 'Identifiant de tâche invalide.' }); return }
  const task = await ProxmoxTask.findOne({ serverId: req.params.id, ownerId: req.session.userId, taskId })
  if (!task) { res.status(404).json({ error: 'Tâche Proxmox introuvable.' }); return }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId }).select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const status = await client.getTaskStatus(task.node, task.taskId)
    task.status = status.status
    task.exitStatus = status.exitstatus ?? null
    task.lastCheckedAt = new Date()
    if (status.status === 'stopped' && !task.finishedAt) task.finishedAt = new Date()
    await task.save()
    feedHisAttention(req.session.userId, buildProxmoxTaskSignals({
      taskId: task.taskId, serverId: String(task.serverId), guestType: task.guestType as 'qemu' | 'lxc', vmid: Number(task.vmid),
      action: String(task.action), status: String(task.status), exitStatus: task.exitStatus,
      observedAt: new Date(task.finishedAt ?? Date.now()).toISOString(),
    }))
    res.setHeader('Cache-Control', 'no-store')
    res.json({ task: { taskId: task.taskId, node: task.node, guestType: task.guestType, vmid: task.vmid, action: task.action, ...status, startedAt: task.startedAt, finishedAt: task.finishedAt } })
  } catch (error) {
    const message = error instanceof ProxmoxApiError ? error.message : 'État de la tâche indisponible.'
    res.status(proxmoxUpstreamErrorStatus(error)).json({ error: message })
  }
}))

proxmoxRouter.get('/servers/:id/tasks/:taskId/log', asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  const taskId = req.params.taskId
  if (!/^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(taskId)) { res.status(400).json({ error: 'Identifiant de tâche invalide.' }); return }
  const startResult = z.coerce.number().int().min(0).max(1000000).safeParse(req.query.start ?? 0)
  const limitResult = z.coerce.number().int().min(1).max(500).safeParse(req.query.limit ?? 200)
  if (!startResult.success || !limitResult.success) { res.status(400).json({ error: 'Pagination du journal invalide.' }); return }
  const task = await ProxmoxTask.findOne({ serverId: req.params.id, ownerId: req.session.userId, taskId })
  if (!task) { res.status(404).json({ error: 'Tâche Proxmox introuvable.' }); return }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId }).select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const log = await client.getTaskLog(task.node, task.taskId, startResult.data, limitResult.data)
    res.setHeader('Cache-Control', 'no-store')
    res.json({ log })
  } catch (error) {
    const message = error instanceof ProxmoxApiError ? error.message : 'Journal de la tâche indisponible.'
    res.status(proxmoxUpstreamErrorStatus(error)).json({ error: message })
  }
}))

proxmoxRouter.get('/servers/:id/guests/:node/:type/:vmid/config', asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(req.params.node)) { res.status(400).json({ error: 'Identifiant de nœud invalide.' }); return }
  const guestTypeResult = z.enum(['qemu', 'lxc']).safeParse(req.params.type)
  if (!guestTypeResult.success) { res.status(400).json({ error: 'Type de machine invalide.' }); return }
  if (!/^[0-9]{1,10}$/.test(req.params.vmid) || !Number.isSafeInteger(Number(req.params.vmid)) || Number(req.params.vmid) < 100) {
    res.status(400).json({ error: 'Identifiant de machine invalide.' }); return
  }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const config = await client.getGuestConfig(req.params.node, guestTypeResult.data, Number(req.params.vmid))
    res.setHeader('Cache-Control', 'no-store')
    res.json({ config: publicGuestConfig(config, guestTypeResult.data), fetchedAt: new Date().toISOString() })
  } catch (error) {
    const message = error instanceof ProxmoxApiError ? error.message : 'Configuration de cette machine indisponible.'
    res.status(proxmoxUpstreamErrorStatus(error)).json({ error: message })
  }
}))

proxmoxRouter.put('/servers/:id/guests/:node/:type/:vmid/config', requireAdmin, asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(req.params.node)) { res.status(400).json({ error: 'Identifiant de nœud invalide.' }); return }
  const typeResult = z.enum(['qemu', 'lxc']).safeParse(req.params.type)
  if (!typeResult.success) { res.status(400).json({ error: 'Type de machine invalide.' }); return }
  if (!/^[0-9]{1,10}$/.test(req.params.vmid) || !Number.isSafeInteger(Number(req.params.vmid)) || Number(req.params.vmid) < 100) {
    res.status(400).json({ error: 'Identifiant de machine invalide.' }); return
  }
  const type = typeResult.data
  const schema = type === 'qemu'
    ? z.object({ name: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/).optional(), cores: z.number().int().min(1).max(64).optional(), memory: z.number().int().min(512).max(1048576).optional(), onboot: z.boolean().optional() }).strict()
    : z.object({ hostname: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/).optional(), cores: z.number().int().min(1).max(64).optional(), memory: z.number().int().min(256).max(1048576).optional(), onboot: z.boolean().optional() }).strict()
  const parsed = schema.safeParse(req.body)
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) { res.status(400).json({ error: 'Paramètres de configuration invalides.' }); return }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId }).select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const vmid = Number(req.params.vmid)
    const execution = await executeProxmoxMutation({
      ownerId: String(req.session.userId), serverId: String(connection._id),
      route: 'PUT /servers/:id/guests/:node/:type/:vmid/config', operation: 'guest.config.update',
      target: { node: req.params.node, guestType: type, guestId: vmid },
    }, req.get('Idempotency-Key'), parsed.data, async () => {
      const guests = type === 'qemu' ? await client.getNodeQemu(req.params.node) : await client.getNodeLxc(req.params.node)
      const guest = guests.find(item => item.vmid === vmid)
      if (!guest) throw Object.assign(new Error('Machine introuvable sur ce nœud.'), { status: 404 })
      if (guest.status !== 'stopped') throw Object.assign(new Error('La machine doit être arrêtée avant toute modification.'), { status: 409 })
      await client.updateGuestConfig(req.params.node, type, vmid, parsed.data)
      return { responseStatus: 200 }
    })
    if (execution.kind === 'conflict') { res.status(409).json({ error: 'Cette clé d’idempotence est déjà liée à une autre mutation.' }); return }
    if (execution.kind === 'unknown') { res.status(409).json({ error: 'Résultat distant indéterminé : réconciliation requise.', operationId: execution.receipt.operationId, state: 'unknown' }); return }
    if (execution.kind === 'in_progress') { res.status(202).json({ accepted: false, inProgress: true, operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'replay' && execution.receipt.state === 'rejected') { res.status(execution.receipt.responseStatus ?? 409).json({ error: 'La tentative précédente a été rejetée.', operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'completed') {
      await recordAuditEvent(req, {
        action: 'proxmox.guest.config.update', targetType: 'guest', targetId: req.params.vmid,
        targetLabel: req.params.node + '/' + type + '/' + req.params.vmid,
        details: { serverId: String(connection._id), fields: Object.keys(parsed.data).join(','), operationId: execution.receipt.operationId },
      })
    }
    res.status(execution.receipt.responseStatus ?? 200).json({ updated: true, operationId: execution.receipt.operationId })
  } catch (error) {
    res.status(proxmoxMutationErrorStatus(error)).json({ error: error instanceof Error ? error.message : 'Modification de configuration impossible.' })
  }
}))

proxmoxRouter.put('/servers/:id/guests/:node/:type/:vmid/disk/resize', requireAdmin, asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(req.params.node)) { res.status(400).json({ error: 'Identifiant de nœud invalide.' }); return }
  const typeResult = z.enum(['qemu', 'lxc']).safeParse(req.params.type)
  if (!typeResult.success) { res.status(400).json({ error: 'Type de machine invalide.' }); return }
  if (!/^[0-9]{1,10}$/.test(req.params.vmid) || !Number.isSafeInteger(Number(req.params.vmid)) || Number(req.params.vmid) < 100) {
    res.status(400).json({ error: 'Identifiant de machine invalide.' }); return
  }
  const parsed = z.object({
    disk: z.string().min(1).max(16),
    increaseGb: z.number().int().min(1).max(2048),
  }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Paramètres d’agrandissement du disque invalides.' }); return }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const type = typeResult.data
    const vmid = Number(req.params.vmid)
    const execution = await executeProxmoxMutation({
      ownerId: String(req.session.userId), serverId: String(connection._id),
      route: 'PUT /servers/:id/guests/:node/:type/:vmid/disk/resize', operation: 'guest.disk.resize',
      target: { node: req.params.node, guestType: type, guestId: vmid },
    }, req.get('Idempotency-Key'), parsed.data, async () => {
      const guests = type === 'qemu' ? await client.getNodeQemu(req.params.node) : await client.getNodeLxc(req.params.node)
      const guest = guests.find(item => item.vmid === vmid)
      if (!guest) throw Object.assign(new Error('Machine introuvable sur ce nœud.'), { status: 404 })
      if (guest.status !== 'stopped') throw Object.assign(new Error('La machine doit être arrêtée avant l’agrandissement du disque.'), { status: 409 })
      const config = await client.getGuestConfig(req.params.node, type, vmid)
      await client.resizeGuestDisk(req.params.node, type, vmid, parsed.data.disk, config, parsed.data.increaseGb)
      return { responseStatus: 200 }
    })
    if (execution.kind === 'conflict') { res.status(409).json({ error: 'Cette clé d’idempotence est déjà liée à une autre mutation.' }); return }
    if (execution.kind === 'unknown') { res.status(409).json({ error: 'Résultat distant indéterminé : réconciliation requise.', operationId: execution.receipt.operationId, state: 'unknown' }); return }
    if (execution.kind === 'in_progress') { res.status(202).json({ accepted: false, inProgress: true, operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'replay' && execution.receipt.state === 'rejected') { res.status(execution.receipt.responseStatus ?? 409).json({ error: 'La tentative précédente a été rejetée.', operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'completed') {
      await recordAuditEvent(req, {
        action: 'proxmox.guest.config.update', targetType: 'guest', targetId: req.params.vmid,
        targetLabel: req.params.node + '/' + type + '/' + req.params.vmid,
        details: { serverId: String(connection._id), disk: parsed.data.disk, increaseGb: parsed.data.increaseGb, operation: 'disk-grow', operationId: execution.receipt.operationId },
      })
    }
    res.status(execution.receipt.responseStatus ?? 200).json({ resized: true, operationId: execution.receipt.operationId })
  } catch (error) {
    res.status(proxmoxMutationErrorStatus(error)).json({ error: error instanceof Error ? error.message : 'Agrandissement du disque impossible.' })
  }
}))

proxmoxRouter.put('/servers/:id/guests/:node/:type/:vmid/network', requireAdmin, asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(req.params.node)) { res.status(400).json({ error: 'Identifiant de nœud invalide.' }); return }
  const typeResult = z.enum(['qemu', 'lxc']).safeParse(req.params.type)
  if (!typeResult.success) { res.status(400).json({ error: 'Type de machine invalide.' }); return }
  if (!/^[0-9]{1,10}$/.test(req.params.vmid) || !Number.isSafeInteger(Number(req.params.vmid)) || Number(req.params.vmid) < 100) {
    res.status(400).json({ error: 'Identifiant de machine invalide.' }); return
  }
  const parsed = z.object({
    interfaceName: z.string().regex(/^net(?:[0-9]|[12][0-9]|3[01])$/).default('net0'),
    bridge: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
    firewall: z.boolean(),
    vlanTag: z.number().int().min(1).max(4094).nullable().optional(),
  }).strict().safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Paramètres réseau invalides.' }); return }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }
  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const type = typeResult.data
    const vmid = Number(req.params.vmid)
    const execution = await executeProxmoxMutation({
      ownerId: String(req.session.userId), serverId: String(connection._id),
      route: 'PUT /servers/:id/guests/:node/:type/:vmid/network', operation: 'guest.network.update',
      target: { node: req.params.node, guestType: type, guestId: vmid },
    }, req.get('Idempotency-Key'), parsed.data, async () => {
      const guests = type === 'qemu' ? await client.getNodeQemu(req.params.node) : await client.getNodeLxc(req.params.node)
      const guest = guests.find(item => item.vmid === vmid)
      if (!guest) throw Object.assign(new Error('Machine introuvable sur ce nœud.'), { status: 404 })
      if (guest.status !== 'stopped') throw Object.assign(new Error('La machine doit être arrêtée avant toute modification réseau.'), { status: 409 })
      const config = await client.getGuestConfig(req.params.node, type, vmid)
      await client.updateGuestNetworkConfig(req.params.node, type, vmid, config, parsed.data)
      return { responseStatus: 200 }
    })
    if (execution.kind === 'conflict') { res.status(409).json({ error: 'Cette clé d’idempotence est déjà liée à une autre mutation.' }); return }
    if (execution.kind === 'unknown') { res.status(409).json({ error: 'Résultat distant indéterminé : réconciliation requise.', operationId: execution.receipt.operationId, state: 'unknown' }); return }
    if (execution.kind === 'in_progress') { res.status(202).json({ accepted: false, inProgress: true, operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'replay' && execution.receipt.state === 'rejected') { res.status(execution.receipt.responseStatus ?? 409).json({ error: 'La tentative précédente a été rejetée.', operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'completed') {
      await recordAuditEvent(req, {
        action: 'proxmox.guest.config.update', targetType: 'guest', targetId: req.params.vmid,
        targetLabel: req.params.node + '/' + type + '/' + req.params.vmid,
        details: { serverId: String(connection._id), fields: parsed.data.interfaceName + '.bridge,' + parsed.data.interfaceName + '.firewall,' + parsed.data.interfaceName + '.tag', operationId: execution.receipt.operationId },
      })
    }
    res.status(execution.receipt.responseStatus ?? 200).json({ updated: true, operationId: execution.receipt.operationId })
  } catch (error) {
    res.status(proxmoxMutationErrorStatus(error)).json({ error: error instanceof Error ? error.message : 'Modification réseau impossible.' })
  }
}))

proxmoxRouter.get('/servers/:id/guests/:node/:type/:vmid/rrd', asyncHandler(async (req, res) => {
  const timeframeResult = z.enum(['hour', 'day', 'week', 'month', 'year']).safeParse(req.query.timeframe ?? 'hour')
  if (!timeframeResult.success) { res.status(400).json({ error: 'Période historique invalide.' }); return }
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(req.params.node)) { res.status(400).json({ error: 'Identifiant de nœud invalide.' }); return }
  const guestTypeResult = z.enum(['qemu', 'lxc']).safeParse(req.params.type)
  if (!guestTypeResult.success) { res.status(400).json({ error: 'Type de machine invalide.' }); return }
  if (!/^[0-9]{1,10}$/.test(req.params.vmid) || !Number.isSafeInteger(Number(req.params.vmid)) || Number(req.params.vmid) < 100) {
    res.status(400).json({ error: 'Identifiant de machine invalide.' }); return
  }
  const guestType: ProxmoxGuestType = guestTypeResult.data
  const vmid = Number(req.params.vmid)
  const timeframe: ProxmoxRrdTimeframe = timeframeResult.data
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) { res.status(404).json({ error: 'Serveur introuvable.' }); return }

  try {
    const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
    const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    try {
      const rrd = await client.getGuestRrdData(req.params.node, guestType, vmid, timeframe)
      res.setHeader('Cache-Control', 'no-store')
      res.json({ rrd, fetchedAt: new Date().toISOString() })
    } catch (error) {
      const message = error instanceof ProxmoxApiError ? error.message : 'Historique temporairement indisponible.'
      res.setHeader('Cache-Control', 'no-store')
      res.json({ rrd: [], rrdError: message, fetchedAt: new Date().toISOString() })
    }
  } catch (error) {
    res.status(proxmoxUpstreamErrorStatus(error)).json({ error: 'Impossible de récupérer les métriques de cette machine.' })
  }
}))

proxmoxRouter.post('/servers/:id/test', requireAdmin, asyncHandler(async (req, res) => {
  if (!env.PROXMOX_TEST_ENDPOINT_ENABLED) {
    res.status(404).json({ error: 'Test de connexion désactivé dans la configuration.' })
    return
  }
  if (!isValidObjectId(req.params.id)) {
    res.status(400).json({ error: 'Identifiant invalide.' })
    return
  }
  const connection = await ServerConnection.findOne({ _id: req.params.id, ownerId: req.session.userId })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) {
    res.status(404).json({ error: 'Serveur introuvable.' })
    return
  }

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
    const [version, nodes] = await Promise.all([client.getVersion(), client.getNodes()])
    connection.lastCheckedAt = new Date()
    connection.lastStatus = 'online'
    await connection.save()
    await recordAuditEvent(req, { action: 'proxmox.server.test', targetType: 'server', targetId: String(connection._id), targetLabel: connection.name, details: { result: 'success' } })
    res.json({ connected: true, version: version.version, release: version.release, nodes })
  } catch (error) {
    connection.lastCheckedAt = new Date()
    connection.lastStatus = 'offline'
    await connection.save()
    await recordAuditEvent(req, { action: 'proxmox.server.test', targetType: 'server', targetId: String(connection._id), targetLabel: connection.name, details: { result: 'failure' } })
    const message = error instanceof ProxmoxApiError ? error.message : 'Échec du test de connexion Proxmox.'
    res.status(proxmoxUpstreamErrorStatus(error)).json({ error: message })
  }
}))

proxmoxRouter.post('/test-connection', requireAdmin, asyncHandler(async (req, res) => {
  if (!env.PROXMOX_TEST_ENDPOINT_ENABLED) {
    res.status(404).json({ error: 'Test de connexion désactivé dans la configuration.' })
    return
  }
  const parsed = credentialsSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Paramètres de connexion invalides.' })
    return
  }
  try {
    const client = new ProxmoxClient(parsed.data, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
    const [version, nodes] = await Promise.all([client.getVersion(), client.getNodes()])
    await recordAuditEvent(req, { action: 'proxmox.server.test', targetType: 'server', targetLabel: parsed.data.baseUrl, details: { result: 'success', mode: 'unsaved' } })
    res.json({ connected: true, version: version.version, release: version.release, nodes })
  } catch (error) {
    await recordAuditEvent(req, { action: 'proxmox.server.test', targetType: 'server', targetLabel: parsed.data.baseUrl, details: { result: 'failure', mode: 'unsaved' } })
    const message = error instanceof ProxmoxApiError ? error.message : 'Échec du test de connexion Proxmox.'
    res.status(proxmoxUpstreamErrorStatus(error)).json({ error: message })
  }
}))
