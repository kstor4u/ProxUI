import { Schema, model, models, type InferSchemaType } from 'mongoose'

const journalSchema = new Schema({
  at: { type: Date, required: true },
  actorId: { type: Schema.Types.ObjectId, required: true },
  event: { type: String, enum: ['created', 'approved', 'rejected', 'cancelled', 'execution-blocked', 'execution-ambiguous', 'reconciliation-recorded'], required: true },
  detail: { type: String, required: true, maxlength: 500 },
  digest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
}, { _id: false, versionKey: false })

const reconciliationSchema = new Schema({
  at: { type: Date, required: true },
  actorId: { type: Schema.Types.ObjectId, required: true },
  decision: { type: String, enum: ['confirmed-applied', 'confirmed-not-applied', 'still-ambiguous'], required: true },
  evidenceRef: { type: String, required: true, maxlength: 128 },
  summary: { type: String, required: true, maxlength: 500 },
  planDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  targetIdentity: { type: String, required: true, maxlength: 256 },
  receiptId: { type: Schema.Types.ObjectId, default: null },
}, { _id: false, versionKey: false })

const hisOperationPlanSchema = new Schema({
  ownerId: { type: Schema.Types.ObjectId, required: true },
  serverId: { type: Schema.Types.ObjectId, ref: 'ServerConnection', required: true },
  intentId: { type: String, required: true, maxlength: 64 },
  idempotencyKey: { type: String, required: true, maxlength: 128 },
  planDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  intent: { type: Schema.Types.Mixed, required: true },
  plan: { type: Schema.Types.Mixed, required: true },
  status: {
    type: String,
    enum: ['pending-approval', 'approved', 'rejected', 'cancelled', 'expired', 'execution-blocked', 'execution-ambiguous', 'reconciled-applied', 'reconciled-not-applied'],
    required: true,
    default: 'pending-approval',
  },
  lockKey: { type: String, default: undefined },
  expiresAt: { type: Date, required: true },
  journal: { type: [journalSchema], default: [] },
  reconciliations: { type: [reconciliationSchema], default: [] },
}, { timestamps: true, versionKey: false, minimize: false })

hisOperationPlanSchema.index({ ownerId: 1, idempotencyKey: 1 }, { unique: true })
hisOperationPlanSchema.index({ ownerId: 1, createdAt: -1 })
hisOperationPlanSchema.index({ lockKey: 1 }, { unique: true, sparse: true })
hisOperationPlanSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export type HisOperationPlanDocument = InferSchemaType<typeof hisOperationPlanSchema>
export const HisOperationPlan = models.HisOperationPlan
  || model('HisOperationPlan', hisOperationPlanSchema)
