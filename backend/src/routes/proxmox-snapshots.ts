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
import { ProxmoxApiError, ProxmoxClient, type ProxmoxGuestType } from '../services/proxmox/client.js'
import { isProxmoxOverload, proxmoxRouteErrorStatus } from '../services/proxmox/http-error.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { requireProxmoxMutationGate } from '../services/proxmox/mutation-gate.js'
import { executeProxmoxMutation } from '../services/proxmox/idempotency.js'

export const proxmoxSnapshotsRouter = Router()
proxmoxSnapshotsRouter.use(requireAuth)
proxmoxSnapshotsRouter.use('/servers/:id/guests', requireProxmoxMutationGate)

const guestTypeSchema = z.enum(['qemu', 'lxc'])
const snapshotNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/).refine((name) => name !== 'current')
const createSchema = z.object({
  name: snapshotNameSchema,
  description: z.string().max(255).refine((value) => !/[\r\n]/.test(value)).optional(),
}).strict()

async function loadTarget(serverId: string, ownerId: string, node: string, type: string, vmid: string) {
  if (!isValidObjectId(serverId)) throw Object.assign(new Error('Identifiant serveur invalide.'), { status: 400 })
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(node)) throw Object.assign(new Error('Identifiant de nœud invalide.'), { status: 400 })
  const guestType = guestTypeSchema.safeParse(type)
  if (!guestType.success) throw Object.assign(new Error('Type de machine invalide.'), { status: 400 })
  if (!/^[0-9]{1,10}$/.test(vmid) || !Number.isSafeInteger(Number(vmid)) || Number(vmid) < 100) {
    throw Object.assign(new Error('Identifiant de machine invalide.'), { status: 400 })
  }
  const connection = await ServerConnection.findOne({ _id: serverId, ownerId }).select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) throw Object.assign(new Error('Serveur introuvable.'), { status: 404 })
  const tokenSecret = decryptSecret({ ciphertext: connection.encryptedTokenSecret, iv: connection.encryptionIv, authTag: connection.encryptionAuthTag })
  const client = new ProxmoxClient({
    baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret,
  }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
  return { connection, client, guestType: guestType.data as ProxmoxGuestType, vmid: Number(vmid) }
}

function validUpid(value: unknown): value is string {
  return typeof value === 'string' && /^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(value)
}

proxmoxSnapshotsRouter.get('/servers/:id/guests/:node/:type/:vmid/snapshots', asyncHandler(async (req, res) => {
  try {
    const target = await loadTarget(req.params.id, req.session.userId!, req.params.node, req.params.type, req.params.vmid)
    const snapshots = await target.client.getGuestSnapshots(req.params.node, target.guestType, target.vmid)
    res.setHeader('Cache-Control', 'no-store')
    res.json({ snapshots: snapshots.map((snapshot) => ({
      name: snapshot.name,
      snaptime: snapshot.snaptime,
      description: typeof snapshot.description === 'string' ? snapshot.description.slice(0, 255) : undefined,
      vmstate: snapshot.vmstate === true,
      parent: snapshot.parent,
    })) })
  } catch (error) {
    const status = proxmoxRouteErrorStatus(error)
    res.status(status).json({ error: error instanceof Error ? error.message : 'Snapshots indisponibles.' })
  }
}))

async function runSnapshotMutation(
  req: Parameters<Parameters<typeof asyncHandler>[0]>[0],
  res: Parameters<Parameters<typeof asyncHandler>[0]>[1],
  action: 'snapshot-create' | 'snapshot-delete' | 'snapshot-rollback',
  snapshotName: string,
  description?: string,
) {
  try {
    const target = await loadTarget(req.params.id, req.session.userId!, req.params.node, req.params.type, req.params.vmid)
    const route = action === 'snapshot-create'
      ? 'POST /servers/:id/guests/:node/:type/:vmid/snapshots'
      : action === 'snapshot-delete'
        ? 'DELETE /servers/:id/guests/:node/:type/:vmid/snapshots/:snapshotName'
        : 'POST /servers/:id/guests/:node/:type/:vmid/snapshots/:snapshotName/rollback'
    const execution = await executeProxmoxMutation({
      ownerId: String(req.session.userId), serverId: String(target.connection._id), route,
      operation: action,
      target: { node: req.params.node, guestType: target.guestType, guestId: target.vmid },
    }, req.get('Idempotency-Key'), { snapshotName, description: description ?? null }, async () => {
      let taskId: string
      if (action === 'snapshot-create') taskId = await target.client.createGuestSnapshot(req.params.node, target.guestType, target.vmid, snapshotName, description)
      else if (action === 'snapshot-delete') taskId = await target.client.deleteGuestSnapshot(req.params.node, target.guestType, target.vmid, snapshotName)
      else taskId = await target.client.rollbackGuestSnapshot(req.params.node, target.guestType, target.vmid, snapshotName)
      if (!validUpid(taskId)) throw new ProxmoxApiError('Proxmox a renvoyé un identifiant de tâche invalide.')
      return { responseStatus: 202, taskId }
    })
    if (execution.kind === 'conflict') { res.status(409).json({ error: 'Cette clé d’idempotence est déjà liée à une autre mutation.' }); return }
    if (execution.kind === 'unknown') { res.status(409).json({ error: 'Résultat distant indéterminé : réconciliation requise.', operationId: execution.receipt.operationId, state: 'unknown' }); return }
    if (execution.kind === 'in_progress') { res.status(202).json({ accepted: false, inProgress: true, operationId: execution.receipt.operationId }); return }
    if (execution.kind === 'replay' && execution.receipt.state === 'rejected') { res.status(execution.receipt.responseStatus ?? 409).json({ error: 'La tentative précédente a été rejetée.', operationId: execution.receipt.operationId }); return }
    const taskId = execution.receipt.taskId
    if (!taskId) throw new ProxmoxApiError('Le reçu de mutation ne contient pas de tâche.')
    let trackingWarning = execution.kind !== 'completed'
    if (execution.kind === 'completed') {
      try {
        await ProxmoxTask.create({
          ownerId: req.session.userId,
          serverId: target.connection._id,
          node: req.params.node,
          taskId,
          guestType: target.guestType,
          vmid: target.vmid,
          action,
          status: 'running',
        })
      } catch { trackingWarning = true }
      const auditAction = action === 'snapshot-create' ? 'proxmox.snapshot.create' : action === 'snapshot-delete' ? 'proxmox.snapshot.delete' : 'proxmox.snapshot.rollback'
      await recordAuditEvent(req, {
        action: auditAction,
        targetType: 'guest',
        targetId: String(target.vmid),
        targetLabel: req.params.node + '/' + target.guestType + '/' + target.vmid,
        details: { serverId: String(target.connection._id), taskId, snapshotName, operationId: execution.receipt.operationId },
      })
    }
    res.status(execution.receipt.responseStatus ?? 202).json({ accepted: true, taskId, action, snapshotName, trackingWarning, operationId: execution.receipt.operationId })
  } catch (error) {
    const status = proxmoxRouteErrorStatus(error)
    res.status(status).json({ error: error instanceof ProxmoxApiError ? error.message : 'Opération de snapshot impossible.' })
  }
}

proxmoxSnapshotsRouter.post('/servers/:id/guests/:node/:type/:vmid/snapshots', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = createSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Nom ou description de snapshot invalide.' }); return }
  await runSnapshotMutation(req, res, 'snapshot-create', parsed.data.name, parsed.data.description)
}))

proxmoxSnapshotsRouter.delete('/servers/:id/guests/:node/:type/:vmid/snapshots/:snapshotName', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = snapshotNameSchema.safeParse(req.params.snapshotName)
  if (!parsed.success) { res.status(400).json({ error: 'Nom de snapshot invalide.' }); return }
  await runSnapshotMutation(req, res, 'snapshot-delete', parsed.data)
}))

proxmoxSnapshotsRouter.post('/servers/:id/guests/:node/:type/:vmid/snapshots/:snapshotName/rollback', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = snapshotNameSchema.safeParse(req.params.snapshotName)
  if (!parsed.success) { res.status(400).json({ error: 'Nom de snapshot invalide.' }); return }
  await runSnapshotMutation(req, res, 'snapshot-rollback', parsed.data)
}))
