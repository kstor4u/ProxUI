import { Schema, model, models } from 'mongoose'

const telegramEventStateSchema = new Schema({
  _id: { type: String, required: true },
  state: { type: String, required: true, maxlength: 64 },
  updatedAt: { type: Date, required: true, default: Date.now },
}, { collection: 'telegram_event_states', versionKey: false })

export const TelegramEventState = models.TelegramEventState
  || model('TelegramEventState', telegramEventStateSchema)
