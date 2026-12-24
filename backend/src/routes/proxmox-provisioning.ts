import { Router } from 'express'
import { isValidObjectId } from 'mongoose'
import { z } from 'zod'
import { env } from '../config/env.js'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { ServerConnection } from '../models/ServerConnection.js'
import { ProxmoxTask } from '../models/ProxmoxTask.js'
import { decryptSecret } from '../services/security/crypto.js'
import { ProxmoxApiError, ProxmoxClient } from '../services/proxmox/client.js'
import { isProxmoxOverload, proxmoxRouteErrorStatus } from '../services/proxmox/http-error.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { requireProxmoxMutationGate } from '../services/proxmox/mutation-gate.js'
import { executeProxmoxMutation } from '../services/proxmox/idempotency.js'

export const proxmoxProvisioningRouter = Router()
proxmoxProvisioningRouter.use(requireAuth)
proxmoxProvisioningRouter.use('/servers/:id/guests', requireProxmoxMutationGate)

const nodeSchema = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/)
const storageSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
const bridgeSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
const common = {
  node: nodeSchema,
  vmid: z.number().int().min(100).max(999999999),
  cores: z.number().int().min(1).max(64),
  memory: z.number().int().min(256).max(1048576),
  bridge: bridgeSchema,
}
const qemuSchema = z.object({
  ...common, memory: z.number().int().min(512).max(1048576), name: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/),
  diskStorage: storageSchema, diskSizeGb: z.number().int().min(8).max(4096),
  iso: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:iso\/[A-Za-z0-9][A-Za-z0-9._+-]{0,180}\.iso$/i).optional(),
}).strict()
const lxcSchema = z.object({
  ...common, hostname: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/),
  template: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:vztmpl\/[A-Za-z0-9._+/-]{1,220}\.tar\.(?:gz|zst|xz)$/), rootfsStorage: storageSchema, diskSizeGb: z.number().int().min(2).max(4096),
}).strict()

async function loadClient(serverId: string, ownerId: string) {
  if (!isValidObjectId(serverId)) throw Object.assign(new Error('Identifiant serveur invalide.'), { status: 400 })
  const connection = await ServerConnection.findOne({ _id: serverId, ownerId }).select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) throw Object.assign(new Error('Serveur introuvable.'), { status: 404 })
  const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
  const client = new ProxmoxClient({ baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
  return { connection, client }
}

async function ensureVmidFree(client: ProxmoxClient, vmid: number) {
  const nodes = await client.getNodes()
  const inventories = await Promise.all(nodes.map(async item => {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(item.node)) throw new ProxmoxApiError('Nom de nœud Proxmox invalide.')
    const [qemu, lxc] = await Promise.all([client.getNodeQemu(item.node), client.getNodeLxc(item.node)])
    return [...qemu, ...lxc]
  }))
  if (inventories.flat().some(guest => guest.vmid === vmid)) {
    throw Object.assign(new Error('Cet ID existe déjà dans le cluster Proxmox.'), { status: 409 })
  }
}

function validUpid(value: unknown): value is string {
  return typeof value === 'string' && /^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(value)
}

async function registerCreation(req: Parameters<Parameters<typeof asyncHandler>[0]>[0], connection: any, node: string, type: 'qemu' | 'lxc', vmid: number, upid: string, operationId: string) {
  let trackingWarning = false
  try {
    await ProxmoxTask.create({ ownerId: req.session.userId, serverId: connection._id, node, taskId: upid, guestType: type, vmid, action: 'create', status: 'running' })
  } catch { trackingWarning = true }
  await recordAuditEvent(req, {
    action: 'proxmox.guest.create', targetType: 'guest', targetId: String(vmid),
    targetLabel: node + '/' + type + '/' + vmid,
    details: { serverId: String(connection._id), taskId: upid, operationId },
  })
  return trackingWarning
}

proxmoxProvisioningRouter.get('/servers/:id/nodes/:node/provisioning-options', asyncHandler(async (req, res) => {
  try {
    const parsedNode = nodeSchema.safeParse(req.params.node)
    if (!parsedNode.success) { res.status(400).json({ error: 'Identifiant de nœud invalide.' }); return }
    const node = parsedNode.data
    const { client } = await loadClient(req.params.id, req.session.userId!)
    const [nodes, storages] = await Promise.all([client.getNodes(), client.getNodeStorage(node)])
    if (!nodes.some(item => item.node === node)) { res.status(404).json({ error: 'Nœud Proxmox introuvable.' }); return }
    const usable = storages.filter(s => s.active !== 0 && s.enabled !== 0 && typeof s.content === 'string')
    const diskStorages = usable.filter(s => s.content!.split(',').some(c => c === 'images' || c === 'rootdir')).map(s => ({ storage: s.storage, content: s.content }))
    const templateStorages = usable.filter(s => s.content!.split(',').includes('vztmpl')).map(s => ({ storage: s.storage, content: s.content }))
    const isoStorages = usable.filter(s => s.content!.split(',').includes('iso')).map(s => ({ storage: s.storage, content: s.content }))
    const [templateResults, isoResults] = await Promise.all([
      Promise.all(templateStorages.map(async s => {
        try { return await client.getStorageContent(node, s.storage, 'vztmpl') } catch (error) { if (isProxmoxOverload(error)) throw error; return [] }
      })),
      Promise.all(isoStorages.map(async s => {
        try { return await client.getStorageContent(node, s.storage, 'iso') } catch (error) { if (isProxmoxOverload(error)) throw error; return [] }
      })),
    ])
    const templates = templateResults.flat().filter(item => typeof item.volid === 'string' && /^([A-Za-z0-9][A-Za-z0-9._-]{0,63}):vztmpl\/[A-Za-z0-9._+/-]{1,220}\.tar\.(?:gz|zst|xz)$/.test(item.volid))
    const isos = isoResults.flat().filter(item => typeof item.volid === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:iso\/[A-Za-z0-9][A-Za-z0-9._+-]{0,180}\.iso$/i.test(item.volid))
    res.setHeader('Cache-Control', 'no-store')
    res.json({ diskStorages, templateStorages: templateStorages.map(s => ({ storage: s.storage })), templates: templates.map(t => ({ volid: t.volid, size: t.size })), isoStorages: isoStorages.map(s => ({ storage: s.storage })), isos: isos.map(t => ({ volid: t.volid, size: t.size })) })
  } catch (error) {
    const status = proxmoxRouteErrorStatus(error)
    res.status(status).json({ error: error instanceof Error ? error.message : 'Options de création indisponibles.' })
  }
}))

proxmoxProvisioningRouter.post('/servers/:id/guests/qemu', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = qemuSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Paramètres de création de VM invalides.' }); return }
  try {
    const { connection, client } = await loadClient(req.params.id, req.session.userId!)
    const data = parsed.data
    const execution = await executeProxmoxMutation({
      ownerId: String(req.session.userId), serverId: String(connection._id),
      route: 'POST /servers/:id/guests/qemu', operation: 'guest.create.qemu',
      target: { node: data.node, guestType: 'qemu', guestId: data.vmid },
    }, req.get('Idempotency-Key'), data, async () => {
      const [storages, nodes] = await Promise.all([client.getNodeStorage(data.node), client.getNodes()])
      if (!nodes.some(n => n.node === data.node)) throw Object.assign(new Error('Nœud Proxmox introuvable.'), { status: 400 })
      const storage = storages.find(s => s.storage === data.diskStorage && s.active !== 0 && s.enabled !== 0 && typeof s.content === 'string' && s.content.split(',').includes('images'))
      if (!storage) throw Object.assign(new Error('Stockage non compatible avec les disques VM.'), { status: 400 })
      if (data.iso) {
        const isoStorage = data.iso.split(':', 1)[0]!
        const available = storages.some(s => s.storage === isoStorage && s.active !== 0 && s.enabled !== 0 && typeof s.content === 'string' && s.content.split(',').includes('iso'))
        if (!available || !(await client.getStorageContent(data.node, isoStorage, 'iso')).some(item => item.volid === data.iso)) {
          throw Object.assign(new Error('Cette image ISO n’est pas disponible sur le nœud.'), { status: 400 })
        }
      }
      await ensureVmidFree(client, data.vmid)
      const taskId = await client.createQemu(data.node, data)
      if (!validUpid(taskId)) throw new ProxmoxApiError('Proxmox a renvoyé un identifiant de tâche invalide.')
      return { responseStatus: 202, taskId }
    })
    if (execution.kind === 'conflict') { res.status(409).json({ error: 'Cette clé d’idempotence est déjà liée à une autre mutation.' }); return }
    if (execution.kind === 'unknown') { res.status(409).json({ error: 'Résultat distant indéterminé : réconciliation requise.', operationId: execution.receipt.operationId, state: 'unknown' }); return }
    if (execution.kind === 'in_progress') { res.status(202).json({ accepted: false, inProgress: true, operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'replay' && execution.receipt.state === 'rejected') { res.status(execution.receipt.responseStatus ?? 409).json({ error: 'La tentative précédente a été rejetée.', operationId: execution.receipt.operationId }); return }
    const taskId = execution.receipt.taskId
    if (!taskId) throw new ProxmoxApiError('Le reçu de mutation ne contient pas de tâche.')
    const trackingWarning = execution.kind === 'completed'
      ? await registerCreation(req, connection, data.node, 'qemu', data.vmid, taskId, execution.receipt.operationId)
      : true
    res.status(execution.receipt.responseStatus ?? 202).json({ accepted: true, taskId, vmid: data.vmid, action: 'create', trackingWarning, operationId: execution.receipt.operationId })
  } catch (error) {
    const status = proxmoxRouteErrorStatus(error)
    res.status(status).json({ error: error instanceof Error ? error.message : 'Création de VM impossible.' })
  }
}))

proxmoxProvisioningRouter.post('/servers/:id/guests/lxc', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = lxcSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Paramètres de création de conteneur invalides.' }); return }
  try {
    const { connection, client } = await loadClient(req.params.id, req.session.userId!)
    const data = parsed.data
    const execution = await executeProxmoxMutation({
      ownerId: String(req.session.userId), serverId: String(connection._id),
      route: 'POST /servers/:id/guests/lxc', operation: 'guest.create.lxc',
      target: { node: data.node, guestType: 'lxc', guestId: data.vmid },
    }, req.get('Idempotency-Key'), data, async () => {
      const [storages, nodes, templates] = await Promise.all([
        client.getNodeStorage(data.node), client.getNodes(), client.getStorageContent(data.node, data.template.split(':', 1)[0]!, 'vztmpl'),
      ])
      if (!nodes.some(n => n.node === data.node)) throw Object.assign(new Error('Nœud Proxmox introuvable.'), { status: 400 })
      const storage = storages.find(s => s.storage === data.rootfsStorage && s.active !== 0 && s.enabled !== 0 && typeof s.content === 'string' && s.content.split(',').includes('rootdir'))
      if (!storage) throw Object.assign(new Error('Stockage non compatible avec les disques de conteneur.'), { status: 400 })
      if (!templates.some(t => t.volid === data.template)) throw Object.assign(new Error('Ce modèle de conteneur est introuvable sur le nœud.'), { status: 400 })
      await ensureVmidFree(client, data.vmid)
      const taskId = await client.createLxc(data.node, data)
      if (!validUpid(taskId)) throw new ProxmoxApiError('Proxmox a renvoyé un identifiant de tâche invalide.')
      return { responseStatus: 202, taskId }
    })
    if (execution.kind === 'conflict') { res.status(409).json({ error: 'Cette clé d’idempotence est déjà liée à une autre mutation.' }); return }
    if (execution.kind === 'unknown') { res.status(409).json({ error: 'Résultat distant indéterminé : réconciliation requise.', operationId: execution.receipt.operationId, state: 'unknown' }); return }
    if (execution.kind === 'in_progress') { res.status(202).json({ accepted: false, inProgress: true, operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'replay' && execution.receipt.state === 'rejected') { res.status(execution.receipt.responseStatus ?? 409).json({ error: 'La tentative précédente a été rejetée.', operationId: execution.receipt.operationId }); return }
    const taskId = execution.receipt.taskId
    if (!taskId) throw new ProxmoxApiError('Le reçu de mutation ne contient pas de tâche.')
    const trackingWarning = execution.kind === 'completed'
      ? await registerCreation(req, connection, data.node, 'lxc', data.vmid, taskId, execution.receipt.operationId)
      : true
    res.status(execution.receipt.responseStatus ?? 202).json({ accepted: true, taskId, vmid: data.vmid, action: 'create', trackingWarning, operationId: execution.receipt.operationId })
  } catch (error) {
    const status = proxmoxRouteErrorStatus(error)
    res.status(status).json({ error: error instanceof Error ? error.message : 'Création de conteneur impossible.' })
  }
}))
