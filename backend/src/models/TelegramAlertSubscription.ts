import mongoose from 'mongoose'

const telegramAlertSubscriptionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
  telegramUserId: { type: Number, required: true, min: 1 },
  enabled: { type: Boolean, required: true, default: true },
  notifyNodeChanges: { type: Boolean, required: true, default: false },
  notifyTaskCompletion: { type: Boolean, required: true, default: false },
  notifyOperationalEvents: { type: Boolean, required: true, default: false },
  maxPerHour: { type: Number, required: true, min: 1, max: 60, default: 20 },
  warningThresholdPercent: { type: Number, required: true, min: 1, max: 99, default: 80 },
  criticalThresholdPercent: { type: Number, required: true, min: 2, max: 100, default: 90 },
  updatedAt: { type: Date, default: Date.now },
}, { collection: 'telegram_alert_subscriptions', versionKey: false })

export const TelegramAlertSubscription = mongoose.models.TelegramAlertSubscription
  || mongoose.model('TelegramAlertSubscription', telegramAlertSubscriptionSchema)
