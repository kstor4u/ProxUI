import { Router } from 'express'
import { isValidObjectId } from 'mongoose'
import { z } from 'zod'
import { env } from '../config/env.js'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { ServerConnection } from '../models/ServerConnection.js'
import { ProxmoxTask } from '../models/ProxmoxTask.js'
import { HisBackupVerification } from '../models/HisBackupVerification.js'
import { buildHisBackupEvidenceExport } from '../services/his/backup-evidence-export.js'
import { buildHisBackupVerificationReceipt } from '../services/his/backup-verification.js'
import { buildBackupProbeArchive, buildBackupProbeSignals, evaluateBackupProbe, findExactBackupListing } from '../services/his/backup-probe.js'
import { feedHisAttention } from '../services/his/attention-feed.js'
import { decryptSecret } from '../services/security/crypto.js'
import { ProxmoxApiError, ProxmoxClient, type ProxmoxGuestType } from '../services/proxmox/client.js'
import { isProxmoxOverload, proxmoxRouteErrorStatus } from '../services/proxmox/http-error.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { requireProxmoxMutationGate } from '../services/proxmox/mutation-gate.js'
import { executeProxmoxMutation } from '../services/proxmox/idempotency.js'

export const proxmoxBackupsRouter = Router()
proxmoxBackupsRouter.use(requireAuth)
proxmoxBackupsRouter.use('/servers/:id/guests', requireProxmoxMutationGate)

const guestTypeSchema = z.enum(['qemu', 'lxc'])
const storageSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
const createSchema = z.object({ storage: storageSchema }).strict()
const evidenceExportSchema = z.object({
  node: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  storage: storageSchema,
  volid: z.string().min(1).max(512),
  format: z.enum(['json', 'markdown']).default('json'),
}).strict()

const evidenceProbeSchema = z.object({
  node: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  type: guestTypeSchema,
  vmid: z.number().int().min(100).max(999999999),
  storage: storageSchema,
  volid: z.string().min(1).max(512).regex(/^[^\u0000-\u001f]+$/),
}).strict()

const restoreSchema = z.object({
  archive: z.string().min(1).max(512),
  targetVmid: z.number().int().min(100).max(999999999),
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

function publicBackup(backup: { volid?: string; format?: string; size?: number; ctime?: number; vmid?: number; notes?: string }, storage: string) {
  return {
    volid: typeof backup.volid === 'string' ? backup.volid.slice(0, 512) : '',
    storage,
    format: typeof backup.format === 'string' ? backup.format.slice(0, 32) : undefined,
    size: typeof backup.size === 'number' && Number.isFinite(backup.size) ? backup.size : undefined,
    ctime: typeof backup.ctime === 'number' && Number.isFinite(backup.ctime) ? backup.ctime : undefined,
    vmid: typeof backup.vmid === 'number' ? backup.vmid : undefined,
    notes: typeof backup.notes === 'string' ? backup.notes.slice(0, 255) : undefined,
  }
}

proxmoxBackupsRouter.get('/servers/:id/guests/:node/:type/:vmid/backups', asyncHandler(async (req, res) => {
  try {
    const target = await loadTarget(req.params.id, req.session.userId!, req.params.node, req.params.type, req.params.vmid)
    const storages = await target.client.getNodeStorage(req.params.node)
    const backupStorages = storages.filter((storage) =>
      typeof storage.content === 'string' &&
      storage.content.split(',').includes('backup') &&
      storage.active !== 0 &&
      storage.enabled !== 0 &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(storage.storage),
    )
    const results = await Promise.all(backupStorages.map(async (storage) => {
      try {
        const backups = await target.client.getGuestBackups(req.params.node, target.guestType, target.vmid, storage.storage)
        return backups.map((backup) => publicBackup(backup, storage.storage)).filter((backup) => backup.volid.length > 0)
      } catch (error) {
        if (isProxmoxOverload(error)) throw error
        return []
      }
    }))
    res.setHeader('Cache-Control', 'no-store')
    res.json({
      backupStorages: backupStorages.map((storage) => ({ storage: storage.storage })),
      backups: results.flat().sort((a, b) => (b.ctime ?? 0) - (a.ctime ?? 0)),
    })
  } catch (error) {
    const status = proxmoxRouteErrorStatus(error)
    res.status(status).json({ error: error instanceof Error ? error.message : 'Sauvegardes indisponibles.' })
  }
}))


/** Owner-scoped, allowlisted export of existing verification receipts; this route performs no Proxmox call. */
proxmoxBackupsRouter.get('/servers/:id/backup-evidence/export', asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) { res.status(400).json({ error: 'Identifiant serveur invalide.' }); return }
  const parsed = evidenceExportSchema.safeParse(req.query)
  if (!parsed.success) { res.status(400).json({ error: 'Périmètre d’export invalide.' }); return }
  const { node, storage, volid, format } = parsed.data
  const records = await HisBackupVerification.find({
    ownerId: req.session.userId,
    'archive.serverId': req.params.id,
    'archive.node': node,
    'archive.storage': storage,
    'archive.volid': volid,
  }).select('snapshotDigest archive method status evidenceLevel observedAt evidenceDigest expiresAt')
    .sort({ observedAt: 1, evidenceDigest: 1 }).limit(100).lean()
  const dossier = buildHisBackupEvidenceExport({
    serverId: req.params.id, node, storage, volid, records,
  })
  res.setHeader('Cache-Control', 'no-store')
  if (format === 'markdown') {
    res.type('text/markdown; charset=utf-8').send(dossier.markdown)
    return
  }
  res.json(dossier.json)
}))

/** Read the verification already recorded by Proxmox for one exact archive; nothing is started remotely. */
proxmoxBackupsRouter.post('/servers/:id/backup-evidence/probe', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = evidenceProbeSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Périmètre de vérification invalide.' }); return }
  const { node, type, vmid, storage, volid } = parsed.data
  try {
    const target = await loadTarget(req.params.id, req.session.userId!, node, type, String(vmid))
    const listing = findExactBackupListing(await target.client.getGuestBackups(node, target.guestType, target.vmid, storage), volid)
    if (listing === 'absent') { res.status(404).json({ error: 'Archive introuvable sur ce stockage.' }); return }
    if (listing === 'ambiguous') { res.status(409).json({ error: 'Archive listée plusieurs fois : aucune preuve enregistrée.' }); return }
    const archive = buildBackupProbeArchive({ serverId: String(target.connection._id), node, storage }, listing)
    const result = evaluateBackupProbe(listing)
    const receipt = buildHisBackupVerificationReceipt({
      ownerId: String(req.session.userId), archive, method: 'proxmox-verify', ...result,
    })
    await HisBackupVerification.updateOne(
      { ownerId: receipt.ownerId, snapshotDigest: receipt.snapshotDigest, method: receipt.method, evidenceDigest: receipt.evidenceDigest },
      { $setOnInsert: receipt },
      { upsert: true, runValidators: true },
    )
    feedHisAttention(req.session.userId, buildBackupProbeSignals(archive, result))
    await recordAuditEvent(req, {
      action: 'his.backup.probe', targetType: 'backup', targetId: receipt.snapshotDigest,
      targetLabel: node + '/' + storage, details: { serverId: archive.serverId, status: receipt.status },
    })
    res.setHeader('Cache-Control', 'no-store')
    res.json({
      verification: {
        snapshotDigest: receipt.snapshotDigest, method: receipt.method, status: receipt.status,
        evidenceLevel: receipt.evidenceLevel, observedAt: receipt.observedAt.toISOString(),
        evidenceDigest: receipt.evidenceDigest, checks: receipt.checks,
      },
    })
  } catch (error) {
    res.status(proxmoxRouteErrorStatus(error)).json({ error: error instanceof ProxmoxApiError ? error.message : 'Vérification de sauvegarde indisponible.' })
  }
}))

async function registerBackupTask(
  req: Parameters<Parameters<typeof asyncHandler>[0]>[0],
  target: Awaited<ReturnType<typeof loadTarget>>,
  taskId: string,
  action: 'backup-create' | 'backup-restore',
  vmid: number,
  details: Record<string, string | number | boolean>,
) {
  let trackingWarning = false
  try {
    await ProxmoxTask.create({
      ownerId: req.session.userId,
      serverId: target.connection._id,
      node: req.params.node,
      taskId,
      guestType: target.guestType,
      vmid,
      action,
      status: 'running',
    })
  } catch { trackingWarning = true }
  await recordAuditEvent(req, {
    action: action === 'backup-create' ? 'proxmox.backup.create' : 'proxmox.backup.restore',
    targetType: 'guest',
    targetId: String(vmid),
    targetLabel: req.params.node + '/' + target.guestType + '/' + vmid,
    details: { serverId: String(target.connection._id), taskId, ...details },
  })
  return trackingWarning
}

proxmoxBackupsRouter.post('/servers/:id/guests/:node/:type/:vmid/backups', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = createSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Stockage de sauvegarde invalide.' }); return }
  try {
    const target = await loadTarget(req.params.id, req.session.userId!, req.params.node, req.params.type, req.params.vmid)
    const execution = await executeProxmoxMutation({
      ownerId: String(req.session.userId), serverId: String(target.connection._id),
      route: 'POST /servers/:id/guests/:node/:type/:vmid/backups', operation: 'backup.create',
      target: { node: req.params.node, guestType: target.guestType, guestId: target.vmid },
    }, req.get('Idempotency-Key'), parsed.data, async () => {
      const storages = await target.client.getNodeStorage(req.params.node)
      const storage = storages.find((item) =>
        item.storage === parsed.data.storage &&
        typeof item.content === 'string' &&
        item.content.split(',').includes('backup') &&
        item.active !== 0 &&
        item.enabled !== 0,
      )
      if (!storage) throw Object.assign(new Error('Ce stockage ne permet pas les sauvegardes.'), { status: 400 })
      const taskId = await target.client.createGuestBackup(req.params.node, target.guestType, target.vmid, storage.storage)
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
      ? await registerBackupTask(req, target, taskId, 'backup-create', target.vmid, { storage: parsed.data.storage, operationId: execution.receipt.operationId })
      : true
    res.status(execution.receipt.responseStatus ?? 202).json({ accepted: true, taskId, action: 'backup-create', trackingWarning, operationId: execution.receipt.operationId })
  } catch (error) {
    const status = proxmoxRouteErrorStatus(error)
    res.status(status).json({
      error: error instanceof Error ? error.message : 'Création de sauvegarde impossible.',
    })
  }
}))

proxmoxBackupsRouter.post('/servers/:id/guests/:node/:type/:vmid/backups/restore', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = restoreSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Paramètres de restauration invalides.' }); return }
  try {
    const target = await loadTarget(req.params.id, req.session.userId!, req.params.node, req.params.type, req.params.vmid)
    const storage = parsed.data.archive.split(':', 1)[0] ?? ''
    if (!storageSchema.safeParse(storage).success) { res.status(400).json({ error: 'Archive de sauvegarde invalide.' }); return }
    const execution = await executeProxmoxMutation({
      ownerId: String(req.session.userId), serverId: String(target.connection._id),
      route: 'POST /servers/:id/guests/:node/:type/:vmid/backups/restore', operation: 'backup.restore',
      target: { node: req.params.node, guestType: target.guestType, guestId: parsed.data.targetVmid },
    }, req.get('Idempotency-Key'), { sourceVmid: target.vmid, archive: parsed.data.archive, targetVmid: parsed.data.targetVmid }, async () => {
      const backups = await target.client.getGuestBackups(req.params.node, target.guestType, target.vmid, storage)
      if (!backups.some((backup) => backup.volid === parsed.data.archive)) {
        throw Object.assign(new Error('Cette archive ne correspond pas à une sauvegarde de cette machine.'), { status: 400 })
      }
      const [qemu, lxc] = await Promise.all([
        target.client.getNodeQemu(req.params.node),
        target.client.getNodeLxc(req.params.node),
      ])
      if ([...qemu, ...lxc].some((guest) => guest.vmid === parsed.data.targetVmid)) {
        throw Object.assign(new Error('Cet identifiant existe déjà sur le nœud. Choisis un nouvel ID.'), { status: 409 })
      }
      const taskId = await target.client.restoreGuestBackup(req.params.node, target.guestType, parsed.data.archive, parsed.data.targetVmid)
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
      ? await registerBackupTask(req, target, taskId, 'backup-restore', parsed.data.targetVmid, {
        sourceVmid: target.vmid, archive: parsed.data.archive, operationId: execution.receipt.operationId,
      })
      : true
    res.status(execution.receipt.responseStatus ?? 202).json({ accepted: true, taskId, action: 'backup-restore', targetVmid: parsed.data.targetVmid, trackingWarning, operationId: execution.receipt.operationId })
  } catch (error) {
    const status = proxmoxRouteErrorStatus(error)
    res.status(status).json({
      error: error instanceof Error ? error.message : 'Restauration de sauvegarde impossible.',
    })
  }
}))
