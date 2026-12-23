import mongoose, { type InferSchemaType } from 'mongoose'

const applicationDeploymentPlanSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  idempotencyKey: { type: String, required: true, immutable: true, match: /^[0-9a-f-]{36}$/ },
  planDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  preview: { type: mongoose.Schema.Types.Mixed, required: true, immutable: true },
  freshness: { type: mongoose.Schema.Types.Mixed, required: true, immutable: true },
  status: { type: String, enum: ['preview', 'blocked', 'invalidated', 'expired', 'approved', 'revoked'], required: true, default: 'preview' },
  staleReasons: { type: [String], default: [] },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  approvedAt: { type: Date, default: null },
  approvedDigest: { type: String, default: null, match: /^[a-f0-9]{64}$/ },
  revokedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  revokedAt: { type: Date, default: null },
  revokedDigest: { type: String, default: null, match: /^[a-f0-9]{64}$/ },
  expiresAt: { type: Date, required: true, immutable: true },
}, { timestamps: true, versionKey: false, minimize: false })

applicationDeploymentPlanSchema.index({ ownerId: 1, idempotencyKey: 1 }, { unique: true })
applicationDeploymentPlanSchema.index({ ownerId: 1, status: 1, createdAt: -1 })
applicationDeploymentPlanSchema.index({ expiresAt: 1 })

export type ApplicationDeploymentPlanDocument = InferSchemaType<typeof applicationDeploymentPlanSchema>
export const ApplicationDeploymentPlan = mongoose.models.ApplicationDeploymentPlan
  || mongoose.model('ApplicationDeploymentPlan', applicationDeploymentPlanSchema)
