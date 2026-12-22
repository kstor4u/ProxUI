import { Schema, model, models, type InferSchemaType } from 'mongoose'

const applicationDeploymentPlanSchema = new Schema({
  ownerId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  createdBy: { type: Schema.Types.ObjectId, required: true, immutable: true },
  idempotencyKey: { type: String, required: true, immutable: true, match: /^[0-9a-f-]{36}$/ },
  planDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  preview: { type: Schema.Types.Mixed, required: true, immutable: true },
  freshness: { type: Schema.Types.Mixed, required: true, immutable: true },
  status: { type: String, enum: ['preview', 'blocked', 'invalidated', 'expired', 'approved'], required: true, default: 'preview' },
  staleReasons: { type: [String], default: [] },
  approvedBy: { type: Schema.Types.ObjectId, default: null, immutable: true },
  approvedAt: { type: Date, default: null, immutable: true },
  approvedDigest: { type: String, default: null, match: /^[a-f0-9]{64}$/, immutable: true },
  expiresAt: { type: Date, required: true, immutable: true },
}, { timestamps: true, versionKey: false, minimize: false })

applicationDeploymentPlanSchema.index({ ownerId: 1, idempotencyKey: 1 }, { unique: true })
applicationDeploymentPlanSchema.index({ ownerId: 1, status: 1, createdAt: -1 })
applicationDeploymentPlanSchema.index({ expiresAt: 1 })

export type ApplicationDeploymentPlanDocument = InferSchemaType<typeof applicationDeploymentPlanSchema>
export const ApplicationDeploymentPlan = models.ApplicationDeploymentPlan
  || model('ApplicationDeploymentPlan', applicationDeploymentPlanSchema)
