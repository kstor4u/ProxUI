import mongoose, { type InferSchemaType } from 'mongoose'

const hisMaintenancePlanSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  digest: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  request: {
    instanceId: { type: String, required: true, maxlength: 128, immutable: true },
    sourceKind: { type: String, required: true, maxlength: 32, immutable: true },
    sourceId: { type: String, required: true, maxlength: 200, immutable: true },
  },
  content: { type: mongoose.Schema.Types.Mixed, required: true, immutable: true },
  state: { type: String, enum: ['draft', 'approved', 'invalidated'], required: true, default: 'draft' },
  approvedBy: { type: mongoose.Schema.Types.ObjectId },
  approvedAt: { type: Date },
  expiresAt: { type: Date, required: true, immutable: true },
}, { timestamps: true, versionKey: false, minimize: false })

hisMaintenancePlanSchema.index({ ownerId: 1, digest: 1 }, { unique: true })
hisMaintenancePlanSchema.index({ ownerId: 1, createdAt: -1 })
hisMaintenancePlanSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export type HisMaintenancePlanDocument = InferSchemaType<typeof hisMaintenancePlanSchema>
export const HisMaintenancePlan = mongoose.models.HisMaintenancePlan
  || mongoose.model('HisMaintenancePlan', hisMaintenancePlanSchema)
