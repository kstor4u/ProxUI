import mongoose, { type InferSchemaType } from 'mongoose'

const journalSchema = new mongoose.Schema({
  at: { type: Date, required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true },
  event: { type: String, enum: ['created', 'approved', 'rejected', 'cancelled', 'execution-blocked'], required: true },
  detail: { type: String, required: true, maxlength: 500 },
  digest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
}, { _id: false, versionKey: false })

const hisOperationPlanSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  serverId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServerConnection', required: true },
  intentId: { type: String, required: true, maxlength: 64 },
  idempotencyKey: { type: String, required: true, maxlength: 128 },
  planDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  intent: { type: mongoose.Schema.Types.Mixed, required: true },
  plan: { type: mongoose.Schema.Types.Mixed, required: true },
  status: {
    type: String,
    enum: ['pending-approval', 'approved', 'rejected', 'cancelled', 'expired', 'execution-blocked'],
    required: true,
    default: 'pending-approval',
  },
  lockKey: { type: String, default: undefined },
  expiresAt: { type: Date, required: true },
  journal: { type: [journalSchema], default: [] },
}, { timestamps: true, versionKey: false, minimize: false })

hisOperationPlanSchema.index({ ownerId: 1, idempotencyKey: 1 }, { unique: true })
hisOperationPlanSchema.index({ ownerId: 1, createdAt: -1 })
hisOperationPlanSchema.index({ lockKey: 1 }, { unique: true, sparse: true })
hisOperationPlanSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export type HisOperationPlanDocument = InferSchemaType<typeof hisOperationPlanSchema>
export const HisOperationPlan = mongoose.models.HisOperationPlan
  || mongoose.model('HisOperationPlan', hisOperationPlanSchema)
