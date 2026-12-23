import mongoose, { type InferSchemaType } from 'mongoose'

const applicationDeploymentPlanEventSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  planId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, default: null, immutable: true },
  type: {
    type: String,
    enum: ['preview.created', 'preview.reused', 'preview.invalidated', 'preview.expired', 'preview.approved', 'preview.revoked'],
    required: true,
    immutable: true,
  },
  planDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  staleReasons: { type: [String], default: [], immutable: true },
  occurredAt: { type: Date, required: true, immutable: true, default: Date.now },
}, { timestamps: false, versionKey: false, strict: 'throw' })

applicationDeploymentPlanEventSchema.index({ ownerId: 1, planId: 1, occurredAt: -1, _id: -1 })
applicationDeploymentPlanEventSchema.index({ occurredAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 180 })

export type ApplicationDeploymentPlanEventDocument = InferSchemaType<typeof applicationDeploymentPlanEventSchema>
export const ApplicationDeploymentPlanEvent = mongoose.models.ApplicationDeploymentPlanEvent
  || mongoose.model('ApplicationDeploymentPlanEvent', applicationDeploymentPlanEventSchema)
