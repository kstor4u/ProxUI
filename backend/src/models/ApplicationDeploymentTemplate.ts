import mongoose, { type InferSchemaType } from 'mongoose'

const applicationDeploymentTemplateSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  schemaVersion: { type: Number, required: true, enum: [1], immutable: true },
  templateId: { type: String, required: true, maxlength: 96, match: /^[a-z0-9][a-z0-9.-]{0,95}$/, immutable: true },
  appId: { type: String, required: true, maxlength: 96, match: /^[a-z0-9][a-z0-9.-]{0,95}$/, immutable: true },
  appVersion: { type: String, required: true, maxlength: 128, match: /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, immutable: true },
  spec: { type: mongoose.Schema.Types.Mixed, required: true, immutable: true },
  specDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  trustState: { type: String, enum: ['unverified', 'trusted', 'rejected'], required: true, default: 'unverified' },
  executionAvailable: { type: Boolean, required: true, default: false, immutable: true },
}, { timestamps: true, versionKey: false, minimize: false })

applicationDeploymentTemplateSchema.index({ ownerId: 1, templateId: 1, appVersion: 1 }, { unique: true })
applicationDeploymentTemplateSchema.index({ ownerId: 1, appId: 1, updatedAt: -1 })

export type ApplicationDeploymentTemplateDocument = InferSchemaType<typeof applicationDeploymentTemplateSchema>
export const ApplicationDeploymentTemplate = mongoose.models.ApplicationDeploymentTemplate
  || mongoose.model('ApplicationDeploymentTemplate', applicationDeploymentTemplateSchema)
