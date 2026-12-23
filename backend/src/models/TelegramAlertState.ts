import mongoose from 'mongoose'

const telegramAlertStateSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  severity: { type: String, enum: ['normal', 'warning', 'critical'], required: true },
  updatedAt: { type: Date, required: true, default: Date.now },
}, { collection: 'telegram_alert_states', versionKey: false })

export const TelegramAlertState = mongoose.models.TelegramAlertState
  || mongoose.model('TelegramAlertState', telegramAlertStateSchema)
