import { Router } from 'express'
import { Types } from 'mongoose'
import { z } from 'zod'
import { asyncHandler } from '../middleware/async-handler.js'
import { requireAuth } from '../middleware/require-auth.js'
import { NotificationDelivery } from '../models/NotificationDelivery.js'
import { TelegramAlertSubscription } from '../models/TelegramAlertSubscription.js'
import { TelegramEventState } from '../models/TelegramEventState.js'

export const notificationsRouter = Router()
notificationsRouter.use(requireAuth)

const querySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict()

const preferenceSchema = z.object({
  notifyNodeChanges: z.boolean().optional(),
  notifyTaskCompletion: z.boolean().optional(),
  notifyOperationalEvents: z.boolean().optional(),
  maxPerHour: z.number().int().min(1).max(60).optional(),
}).strict().refine(value => Object.keys(value).length > 0)

function publicPreferences(subscription: {
  telegramUserId?: number
  notifyNodeChanges?: boolean
  notifyTaskCompletion?: boolean
  notifyOperationalEvents?: boolean
  maxPerHour?: number
} | null) {
  return {
    configured: Boolean(subscription?.telegramUserId),
    channel: 'telegram' as const,
    notifyNodeChanges: subscription?.notifyNodeChanges ?? false,
    notifyTaskCompletion: subscription?.notifyTaskCompletion ?? false,
    notifyOperationalEvents: subscription?.notifyOperationalEvents ?? false,
    maxPerHour: subscription?.maxPerHour ?? 20,
  }
}

notificationsRouter.get('/', asyncHandler(async (req, res) => {
  const parsed = querySchema.safeParse(req.query)
  if (!parsed.success) {
    res.status(400).json({ error: 'Paramètres de pagination invalides.' })
    return
  }
  const ownerId = req.session.userId
  if (!ownerId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const { page, limit } = parsed.data
  const filter = { ownerId }
  const [records, total] = await Promise.all([
    NotificationDelivery.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .select('channel eventType eventKey title message status errorCode attempts createdAt deliveredAt')
      .lean(),
    NotificationDelivery.countDocuments(filter),
  ])
  res.setHeader('Cache-Control', 'no-store')
  res.json({
    notifications: records.map(record => ({
      id: String(record._id),
      channel: record.channel,
      eventType: record.eventType,
      title: record.title,
      message: record.message,
      status: record.status,
      errorCode: record.errorCode,
      attempts: record.attempts,
      createdAt: record.createdAt,
      deliveredAt: record.deliveredAt,
    })),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  })
}))

notificationsRouter.get('/preferences', asyncHandler(async (req, res) => {
  const ownerId = req.session.userId
  if (!ownerId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const subscription = await TelegramAlertSubscription.findOne({ userId: ownerId }).lean().exec()
  res.setHeader('Cache-Control', 'no-store')
  res.json({ preferences: publicPreferences(subscription) })
}))

notificationsRouter.patch('/preferences', asyncHandler(async (req, res) => {
  const parsed = preferenceSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Préférences de notification invalides.' })
    return
  }
  const ownerId = req.session.userId
  if (!ownerId) { res.status(401).json({ error: 'Authentification requise.' }); return }
  const subscription = await TelegramAlertSubscription.findOneAndUpdate(
    { userId: ownerId },
    { $set: { ...parsed.data, updatedAt: new Date() } },
    { new: true },
  ).lean().exec()
  if (!subscription) {
    res.status(409).json({ error: 'Associe d’abord ton compte Telegram à ProxOS avant de modifier ces préférences.' })
    return
  }
  if (parsed.data.notifyOperationalEvents === true) {
    await TelegramEventState.updateOne(
      { _id: 'audit:' + ownerId },
      { $set: { state: new Types.ObjectId().toHexString(), updatedAt: new Date() } },
      { upsert: true },
    )
  }
  res.setHeader('Cache-Control', 'no-store')
  res.json({ preferences: publicPreferences(subscription) })
}))
