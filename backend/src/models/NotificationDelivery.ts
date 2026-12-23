import mongoose from 'mongoose'

const notificationDeliverySchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  channel: { type: String, enum: ['telegram'], required: true },
  eventType: { type: String, enum: ['node_state', 'task_completion', 'audit_event', 'storage_threshold'], required: true },
  eventKey: { type: String, required: true, maxlength: 256 },
  title: { type: String, required: true, maxlength: 160 },
  message: { type: String, required: true, maxlength: 3900 },
  status: { type: String, enum: ['pending', 'sending', 'sent', 'failed', 'suppressed'], required: true, default: 'pending' },
  errorCode: { type: String, enum: ['telegram_delivery_failed', 'rate_limit', null], default: null },
  attempts: { type: Number, required: true, min: 0, default: 0 },
  lastAttemptAt: { type: Date, default: null },
  deliveredAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false, collection: 'notification_deliveries' })

notificationDeliverySchema.index({ ownerId: 1, channel: 1, eventKey: 1 }, { unique: true })
notificationDeliverySchema.index({ ownerId: 1, createdAt: -1 })
notificationDeliverySchema.index({ ownerId: 1, channel: 1, status: 1, deliveredAt: -1 })

export const NotificationDelivery = mongoose.models.NotificationDelivery
  || mongoose.model('NotificationDelivery', notificationDeliverySchema)
