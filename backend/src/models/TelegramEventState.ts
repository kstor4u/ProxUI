import mongoose from 'mongoose'

const telegramEventStateSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  state: { type: String, required: true, maxlength: 64 },
  updatedAt: { type: Date, required: true, default: Date.now },
}, { collection: 'telegram_event_states', versionKey: false })

export const TelegramEventState = mongoose.models.TelegramEventState
  || mongoose.model('TelegramEventState', telegramEventStateSchema)
