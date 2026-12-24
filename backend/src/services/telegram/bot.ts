import { randomBytes } from 'node:crypto'
import { isValidObjectId, Types } from 'mongoose'
import { env } from '../../config/env.js'
import { parseTelegramCommand } from './commands.js'
import { User } from '../../models/User.js'
import { ServerConnection } from '../../models/ServerConnection.js'
import { ProxmoxTask } from '../../models/ProxmoxTask.js'
import { AuditLog } from '../../models/AuditLog.js'
import { TelegramBotState } from '../../models/TelegramBotState.js'
import { TelegramAlertSubscription } from '../../models/TelegramAlertSubscription.js'
import { TelegramAlertState } from '../../models/TelegramAlertState.js'
import { TelegramEventState } from '../../models/TelegramEventState.js'
import { NotificationDelivery } from '../../models/NotificationDelivery.js'
import { decryptSecret } from '../security/crypto.js'
import { ProxmoxApiError, ProxmoxClient, type ProxmoxGuestType } from '../proxmox/client.js'
import { DEFAULT_STORAGE_ALERT_THRESHOLDS, parseStorageAlertThresholds, storageAlertSeverity } from './alerts.js'
import { nodeStateTransition, isTaskCompletion } from './events.js'
import { canRetryNotification, isNotificationRateLimited } from './delivery-policy.js'
import { executeProxmoxMutation } from '../proxmox/idempotency.js'
import { isProxmoxMutationLocked } from '../proxmox/mutation-gate.js'

interface TelegramUpdate {
  update_id: number
  message?: {
    text?: string
    from?: { id: number }
    chat: { id: number; type: string }
  }
}

interface TelegramUser {
  _id: unknown
  email: string
  role: 'admin' | 'user'
}

interface PendingAction {
  telegramUserId: number
  userId: string
  serverId: string
  node: string
  guestType: ProxmoxGuestType
  vmid: number
  action: 'start' | 'shutdown' | 'reboot'
  expiresAt: number
  idempotencyKey: string
}

const pendingActions = new Map<string, PendingAction>()
const lastCommandAt = new Map<number, number>()
const stateId = 'telegram-polling'
let polling = false

async function telegramApi<T>(method: string, payload: Record<string, unknown>): Promise<T> {
  const response = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
    redirect: 'error',
  })
  if (!response.ok) throw new Error('Telegram API request failed.')
  const result = await response.json() as { ok?: boolean; result?: T }
  if (result.ok !== true || result.result === undefined) throw new Error('Telegram API returned an invalid response.')
  return result.result
}

async function sendMessage(chatId: number, text: string): Promise<void> {
  await telegramApi('sendMessage', {
    chat_id: chatId,
    text: text.slice(0, 3900),
    disable_web_page_preview: true,
  })
}

async function resolveUser(telegramUserId: number): Promise<TelegramUser | null> {
  const email = env.TELEGRAM_USER_MAP[String(telegramUserId)]
  if (!email) return null
  return User.findOne({ email: email.toLowerCase(), deletionPendingAt: null }).select('email role').lean().exec() as Promise<TelegramUser | null>
}

async function loadClient(serverId: string, userId: string) {
  if (!isValidObjectId(serverId)) throw new Error('Identifiant serveur invalide.')
  const connection = await ServerConnection.findOne({ _id: serverId, ownerId: userId })
    .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
  if (!connection) throw new Error('Serveur Proxmox introuvable pour ce compte.')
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
  return { connection, client }
}

function prunePendingActions() {
  const now = Date.now()
  for (const [code, action] of pendingActions) if (action.expiresAt <= now) pendingActions.delete(code)
  if (pendingActions.size > 500) {
    const oldest = pendingActions.keys().next().value as string | undefined
    if (oldest) pendingActions.delete(oldest)
  }
}

async function listServers(chatId: number, user: TelegramUser) {
  const servers = await ServerConnection.find({ ownerId: user._id }).select('_id name baseUrl').sort({ createdAt: -1 }).lean()
  if (!servers.length) { await sendMessage(chatId, 'Aucun serveur Proxmox associé à ce compte.'); return }
  await sendMessage(chatId, servers.map((server) =>
    server.name + ' — ' + server.baseUrl + '\nID : ' + String(server._id),
  ).join('\n\n'))
}

async function showStatus(chatId: number, user: TelegramUser, serverId: string) {
  const { client } = await loadClient(serverId, String(user._id))
  const [version, nodes] = await Promise.all([client.getVersion(), client.getNodes()])
  const lines = nodes.map((node) =>
    node.node + ' — ' + node.status + ' — CPU ' + Math.round((node.cpu ?? 0) * 100) + '%',
  )
  await sendMessage(chatId, 'Proxmox VE ' + version.version + '\n' + (lines.join('\n') || 'Aucun nœud.'))
}

async function showNode(chatId: number, user: TelegramUser, serverId: string, nodeName: string) {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(nodeName)) throw new Error('Nom de nœud invalide.')
  const { client } = await loadClient(serverId, String(user._id))
  const nodes = await client.getNodes()
  if (!nodes.some((node) => node.node === nodeName)) {
    await sendMessage(chatId, 'Nœud Proxmox introuvable.')
    return
  }
  const status = await client.getNodeStatus(nodeName)
  const cpu = typeof status.cpu === 'number' && Number.isFinite(status.cpu)
    ? Math.round(status.cpu * 100) + '%'
    : 'indisponible'
  const memory = status.memory
  const used = typeof memory?.used === 'number' && Number.isFinite(memory.used) && memory.used >= 0
    ? (memory.used / 1024 ** 3).toFixed(1) + ' Gio'
    : '—'
  const total = typeof memory?.total === 'number' && Number.isFinite(memory.total) && memory.total > 0
    ? (memory.total / 1024 ** 3).toFixed(1) + ' Gio'
    : '—'
  const ram = typeof memory?.used === 'number' && typeof memory.total === 'number' && memory.total > 0
    ? Math.min(100, Math.round(memory.used / memory.total * 100)) + '%'
    : 'indisponible'
  const uptime = typeof status.uptime === 'number' && Number.isFinite(status.uptime) && status.uptime >= 0
    ? Math.floor(status.uptime / 86400) + ' j ' + Math.floor(status.uptime % 86400 / 3600) + ' h'
    : 'indisponible'
  await sendMessage(chatId, nodeName + '\\nCPU : ' + cpu + '\\nRAM : ' + ram + ' (' + used + ' / ' + total + ')' + '\\nUptime : ' + uptime)
}

async function showGuest(chatId: number, user: TelegramUser, serverId: string, nodeName: string, type: string, rawVmid: string) {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(nodeName) || (type !== 'qemu' && type !== 'lxc') || !/^[0-9]{1,10}$/.test(rawVmid)) {
    throw new Error('Paramètres de machine invalides. Syntaxe : /guest SERVER_ID NODE qemu|lxc VMID')
  }
  const vmid = Number(rawVmid)
  if (!Number.isSafeInteger(vmid) || vmid < 100) throw new Error('Identifiant de machine invalide.')
  const { client } = await loadClient(serverId, String(user._id))
  const nodes = await client.getNodes()
  if (!nodes.some((node) => node.node === nodeName)) {
    await sendMessage(chatId, 'Nœud Proxmox introuvable.')
    return
  }
  const guests = type === 'qemu' ? await client.getNodeQemu(nodeName) : await client.getNodeLxc(nodeName)
  const guest = guests.find((item) => item.vmid === vmid)
  if (!guest) {
    await sendMessage(chatId, 'VM/CT introuvable sur ce nœud.')
    return
  }
  const formatBytes = (value: number | undefined) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? (value / 1024 ** 3).toFixed(1) + ' Gio'
      : 'indisponible'
  const memory = typeof guest.mem === 'number' && typeof guest.maxmem === 'number' && guest.maxmem > 0
    ? Math.min(100, Math.round(guest.mem / guest.maxmem * 100)) + '%'
    : 'indisponible'
  const disk = typeof guest.disk === 'number' && typeof guest.maxdisk === 'number' && guest.maxdisk > 0
    ? Math.min(100, Math.round(guest.disk / guest.maxdisk * 100)) + '%'
    : 'indisponible'
  const cpu = typeof guest.cpu === 'number' && Number.isFinite(guest.cpu)
    ? Math.round(guest.cpu * 100) + '%'
    : 'indisponible'
  const uptime = typeof guest.uptime === 'number' && Number.isFinite(guest.uptime) && guest.uptime >= 0
    ? Math.floor(guest.uptime / 86400) + ' j ' + Math.floor(guest.uptime % 86400 / 3600) + ' h'
    : 'indisponible'
  await sendMessage(chatId,
    (guest.name ?? 'VM/CT') + ' · ' + type.toUpperCase() + ' ' + vmid + '\n' +
    'Nœud : ' + nodeName + '\nÉtat : ' + guest.status + '\nCPU : ' + cpu + '\n' +
    'RAM : ' + memory + ' (' + formatBytes(guest.mem) + ' / ' + formatBytes(guest.maxmem) + ')\n' +
    'Disque : ' + disk + ' (' + formatBytes(guest.disk) + ' / ' + formatBytes(guest.maxdisk) + ')\n' +
    'Uptime : ' + uptime,
  )
}

async function listStorage(chatId: number, user: TelegramUser, serverId: string) {
  const { client } = await loadClient(serverId, String(user._id))
  const nodes = await client.getNodes()
  const lines: string[] = []
  for (const node of nodes) {
    const storage = await client.getNodeStorage(node.node)
    lines.push(node.node + ':')
    for (const item of storage) {
      const usedBytes = typeof item.used === 'number' && Number.isFinite(item.used) ? item.used : null
      const totalBytes = typeof item.total === 'number' && Number.isFinite(item.total) ? item.total : null
      const usage = usedBytes !== null && totalBytes !== null && totalBytes > 0
        ? Math.min(100, Math.round(usedBytes / totalBytes * 100))
        : null
      const state = usage === null ? 'indisponible' : usage >= 90 ? 'CRITIQUE' : usage >= 80 ? 'à surveiller' : 'normal'
      const used = usedBytes !== null && usedBytes >= 0 ? (usedBytes / 1024 ** 3).toFixed(1) + ' Gio' : '—'
      const total = totalBytes !== null && totalBytes > 0 ? (totalBytes / 1024 ** 3).toFixed(1) + ' Gio' : '—'
      lines.push(item.storage + ' · ' + state + ' · ' + (usage === null ? '—' : usage + '%') + ' · ' + used + ' / ' + total)
    }
  }
  await sendMessage(chatId, lines.join('\n').slice(0, 3900) || 'Aucun stockage trouvé.')
}

async function listGuests(chatId: number, user: TelegramUser, serverId: string) {
  const { client } = await loadClient(serverId, String(user._id))
  const nodes = await client.getNodes()
  const lines: string[] = []
  for (const node of nodes) {
    const [qemu, lxc] = await Promise.all([client.getNodeQemu(node.node), client.getNodeLxc(node.node)])
    lines.push(node.node + ':')
    for (const guest of qemu) lines.push('VM ' + guest.vmid + ' — ' + (guest.name ?? 'sans nom') + ' — ' + guest.status)
    for (const guest of lxc) lines.push('CT ' + guest.vmid + ' — ' + (guest.name ?? 'sans nom') + ' — ' + guest.status)
  }
  await sendMessage(chatId, lines.join('\n').slice(0, 3900) || 'Aucune VM ou CT trouvé.')
}

async function listTasks(chatId: number, user: TelegramUser, serverId: string) {
  if (!isValidObjectId(serverId)) throw new Error('Identifiant serveur invalide.')
  const connection = await ServerConnection.findOne({ _id: serverId, ownerId: user._id }).select('_id')
  if (!connection) throw new Error('Serveur Proxmox introuvable pour ce compte.')
  const tasks = await ProxmoxTask.find({ serverId: connection._id, ownerId: user._id })
    .sort({ createdAt: -1 }).limit(10).select('node guestType vmid action status exitStatus createdAt').lean()
  if (!tasks.length) { await sendMessage(chatId, 'Aucune tâche récente.'); return }
  await sendMessage(chatId, tasks.map((task) =>
    task.action + ' · ' + task.guestType.toUpperCase() + ' ' + task.vmid + ' · ' + task.status + '\n' +
    task.node + ' · ' + (task.createdAt ? new Date(task.createdAt).toLocaleString('fr-FR') : 'date inconnue') +
    (task.exitStatus ? ' · ' + task.exitStatus : ''),
  ).join('\n\n'))
}

async function requestGuestAction(
  chatId: number,
  telegramUserId: number,
  user: TelegramUser,
  action: PendingAction['action'],
  args: string[],
) {
  if (user.role !== 'admin') { await sendMessage(chatId, 'Cette action est réservée aux administrateurs ProxOS.'); return }
  if (args.length !== 4) {
    await sendMessage(chatId, 'Syntaxe : /' + (action === 'start' ? 'startvm' : action === 'shutdown' ? 'shutdownvm' : 'rebootvm') + ' SERVER_ID NODE qemu|lxc VMID')
    return
  }
  const [serverId, node, type, rawVmid] = args
  if (!serverId || !node || (type !== 'qemu' && type !== 'lxc') || !rawVmid || !/^[0-9]{1,10}$/.test(rawVmid)) {
    await sendMessage(chatId, 'Paramètres de machine invalides.')
    return
  }
  const vmid = Number(rawVmid)
  if (!Number.isSafeInteger(vmid) || vmid < 100 || !/^[A-Za-z0-9._-]{1,64}$/.test(node)) {
    await sendMessage(chatId, 'Identifiant de machine ou de nœud invalide.')
    return
  }
  const { client } = await loadClient(serverId, String(user._id))
  const nodes = await client.getNodes()
  if (!nodes.some((item) => item.node === node)) { await sendMessage(chatId, 'Nœud Proxmox introuvable.'); return }
  const guests = type === 'qemu' ? await client.getNodeQemu(node) : await client.getNodeLxc(node)
  const guest = guests.find((item) => item.vmid === vmid)
  if (!guest) { await sendMessage(chatId, 'VM/CT introuvable sur ce nœud.'); return }
  prunePendingActions()
  const code = randomBytes(3).toString('hex').toUpperCase()
  pendingActions.set(code, {
    telegramUserId,
    userId: String(user._id),
    serverId,
    node,
    guestType: type,
    vmid,
    action,
    idempotencyKey: randomBytes(32).toString('hex'),
    expiresAt: Date.now() + 60_000,
  })
  await sendMessage(chatId,
    'Confirmation requise : ' + action + ' ' + type.toUpperCase() + ' ' + vmid + ' sur ' + node +
    '. Réponds /confirm ' + code + ' dans les 60 secondes, ou /cancel ' + code + '.',
  )
}

async function confirmGuestAction(chatId: number, telegramUserId: number, user: TelegramUser, code?: string) {
  if (!code) { await sendMessage(chatId, 'Syntaxe : /confirm CODE'); return }
  const pending = pendingActions.get(code.toUpperCase())
  if (!pending || pending.expiresAt <= Date.now()) {
    pendingActions.delete(code.toUpperCase())
    await sendMessage(chatId, 'Confirmation expirée ou inconnue.')
    return
  }
  if (pending.telegramUserId !== telegramUserId || pending.userId !== String(user._id)) {
    await sendMessage(chatId, 'Cette confirmation ne correspond pas à ton compte Telegram.')
    return
  }
  if (user.role !== 'admin') { pendingActions.delete(code.toUpperCase()); await sendMessage(chatId, 'Rôle administrateur requis.'); return }
  pendingActions.delete(code.toUpperCase())
  if (isProxmoxMutationLocked()) {
    await sendMessage(chatId, 'Actions Proxmox verrouillées par la configuration de sécurité. La confirmation a été annulée.');
    return
  }
  const { connection, client } = await loadClient(pending.serverId, String(user._id))
  const execution = await executeProxmoxMutation({
    ownerId: String(user._id),
    serverId: String(connection._id),
    route: 'TELEGRAM /confirm',
    operation: 'guest.action.' + pending.action,
    target: { node: pending.node, guestType: pending.guestType, guestId: pending.vmid },
  }, pending.idempotencyKey, { action: pending.action }, async () => {
    const taskId = await client.runGuestAction(pending.node, pending.guestType, pending.vmid, pending.action)
    if (!/^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(taskId)) throw new ProxmoxApiError('Proxmox a renvoyé un identifiant de tâche invalide.')
    return { responseStatus: 202, taskId }
  })
  if (execution.kind !== 'completed') {
    const message = execution.kind === 'conflict' ? 'Clé de mutation en conflit.'
      : execution.kind === 'unknown' ? 'Résultat distant indéterminé : réconciliation requise. Aucune nouvelle action ne sera envoyée.'
      : execution.kind === 'in_progress' ? 'Action déjà en cours. Aucune nouvelle action ne sera envoyée.'
      : 'Action déjà traitée. Reçu : ' + execution.receipt.operationId
    await sendMessage(chatId, message)
    return
  }
  const taskId = execution.receipt.taskId
  if (!taskId) throw new ProxmoxApiError('Reçu Proxmox sans identifiant de tâche.')
  let trackingWarning = false
  try {
    await ProxmoxTask.create({
      notificationEligibleAt: new Date(),
      ownerId: user._id,
      serverId: connection._id,
      node: pending.node,
      taskId,
      guestType: pending.guestType,
      vmid: pending.vmid,
      action: pending.action,
      status: 'running',
    })
  } catch { trackingWarning = true }
  let auditWarning = false
  try {
    await AuditLog.create({
      actorId: String(user._id),
      actorEmail: user.email,
      action: pending.action === 'start' ? 'proxmox.guest.start' : pending.action === 'shutdown' ? 'proxmox.guest.shutdown' : 'proxmox.guest.reboot',
      targetType: 'guest',
      targetId: String(pending.vmid),
      targetLabel: pending.node + '/' + pending.guestType + '/' + pending.vmid,
      details: { serverId: String(connection._id), taskId, source: 'telegram' },
    })
  } catch { auditWarning = true }
  await sendMessage(chatId,
    'Action envoyée à Proxmox. Tâche : ' + taskId +
    (trackingWarning ? '\nAttention : suivi local non enregistré.' : '') +
    (auditWarning ? '\nAttention : journal d’audit indisponible.' : ''),
  )
}

async function configureAlerts(chatId: number, user: TelegramUser, enabled: boolean) {
  const subscription = await TelegramAlertSubscription.findOneAndUpdate(
    { userId: user._id },
    { $set: { telegramUserId: chatId, enabled } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean().exec() as { warningThresholdPercent?: number; criticalThresholdPercent?: number } | null
  await sendMessage(chatId, enabled
    ? 'Alertes de stockage activées. Vérification toutes les 5 minutes (seuils : ' +
      (subscription?.warningThresholdPercent ?? DEFAULT_STORAGE_ALERT_THRESHOLDS.warning) + ' % et ' +
      (subscription?.criticalThresholdPercent ?? DEFAULT_STORAGE_ALERT_THRESHOLDS.critical) + ' %).'
    : 'Alertes de stockage désactivées.')
}

async function configureAlertThresholds(chatId: number, user: TelegramUser, args: string[]) {
  const current = await TelegramAlertSubscription.findOne({ userId: user._id })
    .select('warningThresholdPercent criticalThresholdPercent')
    .lean()
    .exec() as { warningThresholdPercent?: number; criticalThresholdPercent?: number } | null
  if (args.length === 0) {
    const warning = current?.warningThresholdPercent ?? DEFAULT_STORAGE_ALERT_THRESHOLDS.warning
    const critical = current?.criticalThresholdPercent ?? DEFAULT_STORAGE_ALERT_THRESHOLDS.critical
    await sendMessage(chatId,
      'Seuils actuels : avertissement à ' + warning + ' %, critique à ' + critical + ' %.' +
      '\nPour les modifier : /alerts thresholds AVERTISSEMENT CRITIQUE (entiers de 1 à 100, avertissement inférieur au seuil critique).',
    )
    return
  }
  if (args.length !== 2) {
    await sendMessage(chatId, 'Syntaxe : /alerts thresholds AVERTISSEMENT CRITIQUE')
    return
  }
  const thresholds = parseStorageAlertThresholds(args[0]!, args[1]!)
  if (!thresholds) {
    await sendMessage(chatId, 'Seuils invalides. Utilise deux entiers de 1 à 100 avec avertissement inférieur au seuil critique.')
    return
  }

  await TelegramAlertSubscription.findOneAndUpdate(
    { userId: user._id },
    {
      $set: {
        telegramUserId: chatId,
        warningThresholdPercent: thresholds.warning,
        criticalThresholdPercent: thresholds.critical,
        updatedAt: new Date(),
      },
      $setOnInsert: { enabled: false },
    },
    { upsert: true, new: true, setDefaultsOnInsert: false },
  )
  await sendMessage(chatId,
    'Seuils enregistrés : avertissement à ' + thresholds.warning + ' %, critique à ' + thresholds.critical + ' %.' +
    '\nÉtat des alertes inchangé. Active-les avec /alerts on.',
  )
}

let alertScanRunning = false

async function scanStorageAlerts(): Promise<void> {
  if (alertScanRunning) return
  alertScanRunning = true
  try {
    const subscriptions = await TelegramAlertSubscription.find({ enabled: true }).lean()
    for (const subscription of subscriptions) {
      try {
        const user = await User.findById(subscription.userId).select('email role').lean().exec() as TelegramUser | null
        if (!user) continue
        const servers = await ServerConnection.find({ ownerId: user._id })
          .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
        for (const server of servers) {
          try {
            const tokenSecret = decryptSecret({
              ciphertext: server.encryptedTokenSecret,
              iv: server.encryptionIv,
              authTag: server.encryptionAuthTag,
            })
            const client = new ProxmoxClient({
              baseUrl: server.baseUrl,
              username: server.username,
              tokenId: server.tokenId,
              tokenSecret,
            }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)
            const nodes = await client.getNodes()
            for (const node of nodes) {
              try {
                const storages = await client.getNodeStorage(node.node)
                for (const storage of storages) {
                  if (storage.active === 0 || storage.enabled === 0 ||
                    typeof storage.used !== 'number' || !Number.isFinite(storage.used) ||
                    typeof storage.total !== 'number' || !Number.isFinite(storage.total) || storage.total <= 0) continue
                  const percent = Math.min(100, Math.round(storage.used / storage.total * 100))
                  const thresholds = {
                    warning: subscription.warningThresholdPercent ?? DEFAULT_STORAGE_ALERT_THRESHOLDS.warning,
                    critical: subscription.criticalThresholdPercent ?? DEFAULT_STORAGE_ALERT_THRESHOLDS.critical,
                  }
                  const severity = storageAlertSeverity(percent, thresholds)
                  const stateId = [String(user._id), String(server._id), node.node, storage.storage].join(':')
                  const previous = await TelegramAlertState.findById(stateId).lean().exec() as { severity?: 'normal' | 'warning' | 'critical' } | null
                  if (previous?.severity !== severity) {
                    let outcome: DeliveryOutcome | 'none' = 'none'
                    if (severity === 'critical' || severity === 'warning') {
                      const title = 'Stockage ' + severity.toUpperCase()
                      outcome = await deliverNotification({
                        ownerId: String(user._id),
                        telegramUserId: subscription.telegramUserId,
                        maxPerHour: subscription.maxPerHour ?? 20,
                        eventType: 'storage_threshold',
                        eventKey: 'storage:' + String(server._id) + ':' + node.node + ':' + storage.storage + ':' + (previous?.severity ?? 'initial') + ':' + severity,
                        title,
                        message: '⚠️ ' + title + String.fromCharCode(10) + server.name + ' · ' +
                          node.node + ' · ' + storage.storage + String.fromCharCode(10) + 'Occupation : ' + percent + '%',
                      })
                    } else if (previous?.severity === 'critical' || previous?.severity === 'warning') {
                      const title = 'Stockage revenu à la normale'
                      outcome = await deliverNotification({
                        ownerId: String(user._id),
                        telegramUserId: subscription.telegramUserId,
                        maxPerHour: subscription.maxPerHour ?? 20,
                        eventType: 'storage_threshold',
                        eventKey: 'storage:' + String(server._id) + ':' + node.node + ':' + storage.storage + ':' + previous.severity + ':normal',
                        title,
                        message: '✅ ' + title + String.fromCharCode(10) + server.name + ' · ' +
                          node.node + ' · ' + storage.storage + String.fromCharCode(10) + 'Occupation : ' + percent + '%',
                      })
                    }
                    if (outcome === 'sent' || outcome === 'suppressed' || outcome === 'failed' || outcome === 'none') {
                      await TelegramAlertState.findOneAndUpdate(
                        { _id: stateId },
                        { $set: { severity, updatedAt: new Date() } },
                        { upsert: true },
                      )
                    }
                  }
                }
              } catch { /* A node failure must not stop checks for other nodes. */ }
            }
          } catch { /* A server failure must not stop checks for other servers. */ }
        }
      } catch { /* Keep the subscription for the next scheduled scan. */ }
    }
  } finally {
    alertScanRunning = false
  }
}


async function configureEventNotifications(chatId: number, user: TelegramUser, kind: 'nodes' | 'tasks' | 'operations', enabled: boolean) {
  const fields = {
    nodes: 'notifyNodeChanges',
    tasks: 'notifyTaskCompletion',
    operations: 'notifyOperationalEvents',
  } as const
  const field = fields[kind]
  await TelegramAlertSubscription.findOneAndUpdate(
    { userId: user._id },
    {
      $set: { telegramUserId: chatId, [field]: enabled, updatedAt: new Date() },
      $setOnInsert: { enabled: false },
    },
    { upsert: true, new: true, setDefaultsOnInsert: false },
  )
  const labels = { nodes: 'changements des nœuds', tasks: 'fin de tâches', operations: 'opérations importantes' }
  if (kind === 'operations' && enabled) {
    await TelegramEventState.updateOne(
      { _id: 'audit:' + String(user._id) },
      { $set: { state: new Types.ObjectId().toHexString(), updatedAt: new Date() } },
      { upsert: true },
    )
  }
  await sendMessage(chatId, 'Notifications ' + labels[kind] + ' ' + (enabled ? 'activées.' : 'désactivées.'))
}

async function configureNotificationRateLimit(chatId: number, user: TelegramUser, value: string | undefined) {
  const maxPerHour = Number(value)
  if (!Number.isInteger(maxPerHour) || maxPerHour < 1 || maxPerHour > 60) {
    await sendMessage(chatId, 'Syntaxe : /events limit 1..60 (notifications par heure)')
    return
  }
  await TelegramAlertSubscription.findOneAndUpdate(
    { userId: user._id },
    {
      $set: { telegramUserId: chatId, maxPerHour, updatedAt: new Date() },
      $setOnInsert: { enabled: false },
    },
    { upsert: true, new: true, setDefaultsOnInsert: false },
  )
  await sendMessage(chatId, 'Limite anti-bruit réglée à ' + maxPerHour + ' notifications par heure.')
}

type DeliveryOutcome = 'sent' | 'suppressed' | 'failed' | 'retry' | 'pending'

async function deliverNotification(input: {
  ownerId: string
  telegramUserId: number
  maxPerHour: number
  eventType: 'node_state' | 'task_completion' | 'audit_event' | 'storage_threshold'
  eventKey: string
  title: string
  message: string
}): Promise<DeliveryOutcome> {
  const filter = { ownerId: input.ownerId, channel: 'telegram', eventKey: input.eventKey }
  let delivery = await NotificationDelivery.findOneAndUpdate(
    filter,
    {
      $setOnInsert: {
        ...filter,
        eventType: input.eventType,
        title: input.title.slice(0, 160),
        message: input.message.slice(0, 3900),
        status: 'pending',
        attempts: 0,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  )
  if (delivery.status === 'sent' || delivery.status === 'suppressed') return delivery.status
  if (delivery.status === 'sending' && delivery.attempts >= 3) {
    if (delivery.lastAttemptAt && Date.now() - delivery.lastAttemptAt.getTime() < 5 * 60_000) return 'pending'
    delivery.status = 'failed'
    delivery.errorCode = 'telegram_delivery_failed'
    await delivery.save()
    return 'failed'
  }
  if (!canRetryNotification(delivery.status, delivery.attempts, delivery.lastAttemptAt ?? null)) {
    return delivery.status === 'failed' && delivery.attempts >= 3 ? 'failed' : 'pending'
  }

  const sentInLastHour = await NotificationDelivery.countDocuments({
    ownerId: input.ownerId,
    channel: 'telegram',
    status: 'sent',
    deliveredAt: { $gte: new Date(Date.now() - 60 * 60_000) },
  })
  if (isNotificationRateLimited(sentInLastHour, input.maxPerHour)) {
    delivery.status = 'suppressed'
    delivery.errorCode = 'rate_limit'
    await delivery.save()
    return 'suppressed'
  }

  const now = new Date()
  const claimed = await NotificationDelivery.findOneAndUpdate(
    { _id: delivery._id, status: delivery.status, attempts: delivery.attempts },
    { $set: { status: 'sending', lastAttemptAt: now, errorCode: null }, $inc: { attempts: 1 } },
    { new: true },
  )
  if (!claimed) return 'pending'
  try {
    await sendMessage(input.telegramUserId, input.message)
    claimed.status = 'sent'
    claimed.deliveredAt = new Date()
    claimed.errorCode = null
    await claimed.save()
    return 'sent'
  } catch {
    claimed.status = 'failed'
    claimed.errorCode = 'telegram_delivery_failed'
    await claimed.save()
    return claimed.attempts >= 3 ? 'failed' : 'retry'
  }
}

function auditEventTitle(action: string): string {
  const labels: Record<string, string> = {
    'proxmox.server.create': 'Serveur Proxmox ajouté',
    'proxmox.server.delete': 'Serveur Proxmox supprimé',
    'proxmox.server.test': 'Test de connexion Proxmox',
    'proxmox.guest.start': 'Démarrage VM/CT',
    'proxmox.guest.shutdown': 'Arrêt VM/CT',
    'proxmox.guest.reboot': 'Redémarrage VM/CT',
    'proxmox.snapshot.create': 'Snapshot créé',
    'proxmox.snapshot.delete': 'Snapshot supprimé',
    'proxmox.snapshot.rollback': 'Snapshot restauré',
    'proxmox.backup.create': 'Sauvegarde créée',
    'proxmox.backup.restore': 'Sauvegarde restaurée',
    'proxmox.guest.create': 'Invité Proxmox créé',
    'proxmox.guest.config.update': 'Configuration invité modifiée',
  }
  return labels[action] ?? 'Événement Proxmox'
}

async function scanOperationalEvents(subscription: {
  userId: unknown
  telegramUserId: number
  maxPerHour?: number
}): Promise<void> {
  const userId = String(subscription.userId)
  const cursorId = 'audit:' + userId
  let cursor = await TelegramEventState.findById(cursorId).lean().exec() as { state?: string } | null
  if (!cursor || !isValidObjectId(cursor.state)) {
    await TelegramEventState.updateOne(
      { _id: cursorId },
      { $set: { state: new Types.ObjectId().toHexString(), updatedAt: new Date() } },
      { upsert: true },
    )
    return
  }
  const events = await AuditLog.find({
    actorId: userId,
    _id: { $gt: new Types.ObjectId(cursor.state) },
    action: { $in: [
      'proxmox.server.create', 'proxmox.server.delete', 'proxmox.server.test',
      'proxmox.guest.start', 'proxmox.guest.shutdown', 'proxmox.guest.reboot',
      'proxmox.snapshot.create', 'proxmox.snapshot.delete', 'proxmox.snapshot.rollback',
      'proxmox.backup.create', 'proxmox.backup.restore', 'proxmox.guest.create',
      'proxmox.guest.config.update',
    ] },
  }).sort({ _id: 1 }).limit(25).lean()
  for (const event of events) {
    const title = auditEventTitle(event.action)
    const target = (event.targetLabel || event.targetType || 'Proxmox').split(String.fromCharCode(10)).join(' ').split(String.fromCharCode(13)).join(' ').slice(0, 128)
    const outcome = await deliverNotification({
      ownerId: userId,
      telegramUserId: subscription.telegramUserId,
      maxPerHour: subscription.maxPerHour ?? 20,
      eventType: 'audit_event',
      eventKey: 'audit:' + String(event._id),
      title,
      message: title + String.fromCharCode(10) + target,
    })
    if (outcome !== 'sent' && outcome !== 'suppressed' && outcome !== 'failed') break
    await TelegramEventState.updateOne(
      { _id: cursorId },
      { $set: { state: String(event._id), updatedAt: new Date() } },
      { upsert: true },
    )
  }
}

let eventScanRunning = false

async function scanProxmoxEvents(): Promise<void> {
  if (eventScanRunning) return
  eventScanRunning = true
  try {
    const subscriptions = await TelegramAlertSubscription.find({
      $or: [{ notifyNodeChanges: true }, { notifyTaskCompletion: true }, { notifyOperationalEvents: true }],
    }).lean()
    for (const subscription of subscriptions) {
      const user = await User.findById(subscription.userId).select('email role').lean().exec() as TelegramUser | null
      if (!user) continue
      if (subscription.notifyOperationalEvents) {
        try { await scanOperationalEvents(subscription) } catch { /* Retry audit delivery on the next scan. */ }
      }
      const servers = await ServerConnection.find({ ownerId: subscription.userId })
        .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag')
      for (const server of servers) {
        try {
          const tokenSecret = decryptSecret({
            ciphertext: server.encryptedTokenSecret,
            iv: server.encryptionIv,
            authTag: server.encryptionAuthTag,
          })
          const client = new ProxmoxClient({
            baseUrl: server.baseUrl,
            username: server.username,
            tokenId: server.tokenId,
            tokenSecret,
          }, fetch, 8_000, env.PROXMOX_ALLOWED_CIDRS)

          if (subscription.notifyNodeChanges) {
            const nodes = await client.getNodes()
            for (const node of nodes) {
              if (!/^[A-Za-z0-9._-]{1,64}$/.test(node.node) || !['online', 'offline'].includes(node.status)) continue
              const stateId = ['node', String(subscription.userId), String(server._id), node.node].join(':')
              const previous = await TelegramEventState.findById(stateId).lean().exec() as { state?: string } | null
              if (!previous) {
                await TelegramEventState.updateOne({ _id: stateId }, { $set: { state: node.status, updatedAt: new Date() } }, { upsert: true })
              } else if (nodeStateTransition(previous.state, node.status)) {
                const title = node.status === 'online' ? 'Nœud revenu en ligne' : 'Nœud hors ligne'
                const outcome = await deliverNotification({
                  ownerId: String(subscription.userId),
                  telegramUserId: subscription.telegramUserId,
                  maxPerHour: subscription.maxPerHour ?? 20,
                  eventType: 'node_state',
                  eventKey: 'node:' + String(server._id) + ':' + node.node + ':' + previous.state + ':' + node.status,
                  title,
                  message: (node.status === 'online' ? '✅ ' : '⚠️ ') + title + String.fromCharCode(10) + server.name + ' · ' + node.node,
                })
                if (outcome === 'sent' || outcome === 'suppressed' || outcome === 'failed') {
                  await TelegramEventState.updateOne({ _id: stateId }, { $set: { state: node.status, updatedAt: new Date() } }, { upsert: true })
                }
              }
            }
          }

          if (subscription.notifyTaskCompletion) {
            const tasks = await ProxmoxTask.find({
              ownerId: subscription.userId,
              serverId: server._id,
              notificationEligibleAt: { $ne: null },
              notificationSentAt: null,
            }).sort({ createdAt: 1 }).limit(25)
            for (const task of tasks) {
              try {
                if (task.status === 'running') {
                  const status = await client.getTaskStatus(task.node, task.taskId)
                  task.status = status.status
                  task.exitStatus = status.exitstatus ?? null
                  task.lastCheckedAt = new Date()
                  if (status.status === 'stopped' && !task.finishedAt) task.finishedAt = new Date()
                  await task.save()
                }
                if (isTaskCompletion(task.status)) {
                  const title = task.exitStatus === 'OK' ? 'Tâche Proxmox terminée' : 'Tâche Proxmox terminée avec anomalie'
                  const outcome = await deliverNotification({
                    ownerId: String(subscription.userId),
                    telegramUserId: subscription.telegramUserId,
                    maxPerHour: subscription.maxPerHour ?? 20,
                    eventType: 'task_completion',
                    eventKey: 'task:' + String(task._id) + ':completed',
                    title,
                    message: (task.exitStatus === 'OK' ? '✅ ' : '⚠️ ') + title + String.fromCharCode(10) +
                      server.name + ' · ' + task.node + ' · ' + task.action + ' · ' + task.guestType.toUpperCase() + ' ' + task.vmid,
                  })
                  if (outcome === 'sent' || outcome === 'suppressed' || outcome === 'failed') {
                    task.notificationSentAt = new Date()
                    await task.save()
                  }
                }
              } catch { /* Retry this task on the next scan; do not expose task logs. */ }
            }
          }

        } catch { /* A server failure must not stop other subscriptions. */ }
      }
    }
  } finally {
    eventScanRunning = false
  }
}

async function processMessage(update: TelegramUpdate): Promise<void> {
  const message = update.message
  const telegramUserId = message?.from?.id
  if (!message?.text || telegramUserId === undefined || message.chat.type !== 'private' || message.chat.id !== telegramUserId) return
  const now = Date.now()
  if (now - (lastCommandAt.get(telegramUserId) ?? 0) < 750) return
  lastCommandAt.set(telegramUserId, now)
  const user = await resolveUser(telegramUserId)
  if (!user) { await sendMessage(message.chat.id, 'Accès refusé : identifiant Telegram non associé à un compte ProxOS.'); return }
  const { command, args } = parseTelegramCommand(message.text)
  try {
    switch (command) {
      case '/start':
      case '/help':
        await sendMessage(message.chat.id,
          'ProxOS Telegram\n' +
          '/servers — serveurs associés\n' +
          '/status SERVER_ID — état du cluster\n' +
          '/vms SERVER_ID — inventaire VM/CT\n' +
          '/storage SERVER_ID — capacité des stockages et alertes\n' +
          '/alerts on|off — activer ou couper les alertes de stockage\n' +
          '/alerts thresholds [AVERTISSEMENT CRITIQUE] — consulter ou modifier les seuils\n' +
          '/events nodes on|off — notifications de changement des nœuds\n' +
          '/events tasks on|off — notifications de fin des tâches\n' +
          '/events operations on|off — événements Proxmox importants\n' +
          '/events limit 1..60 — limite anti-bruit par heure\n' +
          '/tasks SERVER_ID — tâches récentes\n' +
          '/startvm SERVER_ID NODE qemu|lxc VMID — démarrer (admin)\n' +
          '/shutdownvm SERVER_ID NODE qemu|lxc VMID — arrêt propre (admin)\n' +
          '/rebootvm SERVER_ID NODE qemu|lxc VMID — redémarrer (admin)\n' +
          '/confirm CODE — confirmer une action\n/cancel CODE — annuler une action',
        )
        break
      case '/servers': await listServers(message.chat.id, user); break
      case '/status':
        if (!args[0]) { await sendMessage(message.chat.id, 'Syntaxe : /status SERVER_ID'); break }
        await showStatus(message.chat.id, user, args[0])
        break
      case '/vms':
        if (!args[0]) { await sendMessage(message.chat.id, 'Syntaxe : /vms SERVER_ID'); break }
        await listGuests(message.chat.id, user, args[0])
        break
      case '/node':
        if (!args[0] || !args[1] || args.length !== 2) {
          await sendMessage(message.chat.id, 'Syntaxe : /node SERVER_ID NODE')
          break
        }
        await showNode(message.chat.id, user, args[0], args[1])
        break
      case '/alerts':
        if (args[0] === 'thresholds') {
          await configureAlertThresholds(message.chat.id, user, args.slice(1))
          break
        }
        if (args.length !== 1 || (args[0] !== 'on' && args[0] !== 'off')) {
          await sendMessage(message.chat.id, 'Syntaxe : /alerts on|off ou /alerts thresholds [AVERTISSEMENT CRITIQUE]')
          break
        }
        await configureAlerts(message.chat.id, user, args[0] === 'on')
        break
      case '/events':
        if (args[0] === 'limit' && args.length === 2) {
          await configureNotificationRateLimit(message.chat.id, user, args[1])
          break
        }
        if ((args[0] !== 'nodes' && args[0] !== 'tasks' && args[0] !== 'operations') || (args[1] !== 'on' && args[1] !== 'off') || args.length !== 2) {
          await sendMessage(message.chat.id, 'Syntaxe : /events nodes|tasks|operations on|off ou /events limit 1..60')
          break
        }
        await configureEventNotifications(message.chat.id, user, args[0], args[1] === 'on')
        break
      case '/storage':
        if (!args[0]) { await sendMessage(message.chat.id, 'Syntaxe : /storage SERVER_ID'); break }
        await listStorage(message.chat.id, user, args[0])
        break
      case '/tasks':
        if (!args[0]) { await sendMessage(message.chat.id, 'Syntaxe : /tasks SERVER_ID'); break }
        await listTasks(message.chat.id, user, args[0])
        break
      case '/startvm': await requestGuestAction(message.chat.id, telegramUserId, user, 'start', args); break
      case '/shutdownvm': await requestGuestAction(message.chat.id, telegramUserId, user, 'shutdown', args); break
      case '/rebootvm': await requestGuestAction(message.chat.id, telegramUserId, user, 'reboot', args); break
      case '/confirm': await confirmGuestAction(message.chat.id, telegramUserId, user, args[0]); break
      case '/cancel': {
        const code = args[0]?.toUpperCase()
        const pending = code ? pendingActions.get(code) : undefined
        if (!code || !pending || pending.telegramUserId !== telegramUserId || pending.userId !== String(user._id)) {
          await sendMessage(message.chat.id, 'Code inconnu ou non associé à ton compte.')
        } else {
          pendingActions.delete(code)
          await sendMessage(message.chat.id, 'Action annulée.')
        }
        break
      }
      default: await sendMessage(message.chat.id, 'Commande inconnue. Utilise /help.')
    }
  } catch (error) {
    const safeMessage = error instanceof ProxmoxApiError ? error.message : error instanceof Error ? error.message : 'Erreur inattendue.'
    await sendMessage(message.chat.id, safeMessage.slice(0, 1000))
  }
}

async function pollTelegram(): Promise<void> {
  let offset = 0
  let loadedState = false
  let webhookCleared = false
  while (polling) {
    try {
      if (!loadedState) {
        const savedState = await TelegramBotState.findById(stateId).lean().exec() as { offset?: number } | null
        offset = savedState?.offset ?? 0
        loadedState = true
      }
      if (!webhookCleared) {
        await telegramApi<boolean>('deleteWebhook', { drop_pending_updates: false })
        webhookCleared = true
      }
      const updates = await telegramApi<TelegramUpdate[]>('getUpdates', {
        offset,
        timeout: 20,
        allowed_updates: ['message'],
      })
      for (const update of updates) {
        try { await processMessage(update) } catch { /* Do not log message contents or credentials. */ }
        offset = update.update_id + 1
        await TelegramBotState.updateOne({ _id: stateId }, { $set: { offset } }, { upsert: true })
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
  }
}

export function startTelegramBot(): void {
  if (!env.TELEGRAM_BOT_TOKEN || polling) return
  polling = true
  setTimeout(() => { void scanStorageAlerts(); void scanProxmoxEvents() }, 10_000)
  setInterval(() => { void scanStorageAlerts(); void scanProxmoxEvents() }, 5 * 60_000)
  void pollTelegram().catch(() => { polling = false })
}
