import mongoose, { type InferSchemaType } from 'mongoose'

const hisAttentionEventSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  schemaVersion: { type: Number, required: true, enum: [1], default: 1, immutable: true },
  fingerprint: { type: String, required: true, minlength: 64, maxlength: 64, match: /^[a-f0-9]{64}$/ },
  source: { type: String, enum: ['proxmox', 'his', 'backup', 'certificate', 'network', 'system'], required: true, immutable: true },
  category: { type: String, required: true, minlength: 1, maxlength: 64, immutable: true },
  code: { type: String, required: true, minlength: 1, maxlength: 96, immutable: true },
  severity: { type: String, enum: ['critical', 'high', 'medium', 'low', 'info'], required: true },
  severityRank: { type: Number, enum: [1, 2, 3, 4, 5], required: true },
  target: {
    serverId: { type: String, required: true, maxlength: 128, immutable: true },
    targetType: { type: String, enum: ['server', 'node', 'vm', 'ct', 'service', 'route'], required: true, immutable: true },
    targetId: { type: String, required: true, maxlength: 160, immutable: true },
  },
  firstObservedAt: { type: Date, required: true, immutable: true },
  lastObservedAt: { type: Date, required: true },
  freshness: { type: String, enum: ['fresh', 'stale', 'unknown'], required: true },
  coverage: { type: String, enum: ['complete', 'partial', 'unavailable'], required: true },
  state: { type: String, enum: ['active', 'acknowledged', 'resolved', 'unknown'], required: true, default: 'active' },
  summary: { type: String, required: true, minlength: 1, maxlength: 240 },
  sourceRef: {
    kind: { type: String, required: true, maxlength: 64, immutable: true },
    id: { type: String, required: true, maxlength: 160, immutable: true },
  },
  expiresAt: { type: Date, required: true },
}, { timestamps: true, versionKey: false, minimize: false })

hisAttentionEventSchema.index({ ownerId: 1, fingerprint: 1 }, { unique: true })
hisAttentionEventSchema.index({ ownerId: 1, state: 1, severityRank: -1, lastObservedAt: -1 })
hisAttentionEventSchema.index({ ownerId: 1, lastObservedAt: -1 })
hisAttentionEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export type HisAttentionEventDocument = InferSchemaType<typeof hisAttentionEventSchema>
export const HisAttentionEvent = mongoose.models.HisAttentionEvent
  || mongoose.model('HisAttentionEvent', hisAttentionEventSchema)
