import mongoose, { type InferSchemaType } from 'mongoose'

const hisReconciliationRecordSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  planId: { type: mongoose.Schema.Types.ObjectId, ref: 'HisOperationPlan', required: true },
  planDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  target: {
    serverId: { type: String, required: true, match: /^[a-f0-9]{24}$/ },
    guestType: { type: String, enum: ['ct', 'vm'], required: true },
    guestId: { type: Number, required: true, min: 1, max: 999999999 },
    instanceId: { type: String, required: true, maxlength: 128 },
  },
  receipt: { type: mongoose.Schema.Types.Mixed, required: true },
  decision: { type: String, enum: ['confirm-no-effect', 'confirm-completed', 'keep-ambiguous'], required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true },
  decidedAt: { type: Date, required: true },
  auditDetail: { type: String, required: true, maxlength: 500 },
}, { timestamps: true, versionKey: false, minimize: false })

hisReconciliationRecordSchema.index({ ownerId: 1, planId: 1 }, { unique: true })
hisReconciliationRecordSchema.index({ ownerId: 1, decidedAt: -1 })

export type HisReconciliationRecordDocument = InferSchemaType<typeof hisReconciliationRecordSchema>
export const HisReconciliationRecord = mongoose.models.HisReconciliationRecord
  || mongoose.model('HisReconciliationRecord', hisReconciliationRecordSchema)
