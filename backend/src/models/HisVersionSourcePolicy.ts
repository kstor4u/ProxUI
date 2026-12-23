import mongoose, { type InferSchemaType } from 'mongoose'

const hisVersionSourcePolicySchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  serviceId: { type: String, required: true, maxlength: 64, match: /^[a-z0-9][a-z0-9-]{0,63}$/ },
  sourceKind: { type: String, enum: ['his-manifest', 'github-release', 'oci-registry', 'apt-package', 'service-probe'], required: true, immutable: true },
  sourceId: { type: String, required: true, minlength: 1, maxlength: 200, immutable: true },
  enabled: { type: Boolean, required: true, default: false },
  maxAgeSeconds: { type: Number, required: true, min: 300, max: 2592000, default: 86400 },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true },
}, { timestamps: true, versionKey: false, minimize: false })

hisVersionSourcePolicySchema.index({ ownerId: 1, serviceId: 1, sourceKind: 1, sourceId: 1 }, { unique: true })
hisVersionSourcePolicySchema.index({ ownerId: 1, enabled: 1, updatedAt: -1 })

export type HisVersionSourcePolicyDocument = InferSchemaType<typeof hisVersionSourcePolicySchema>
export const HisVersionSourcePolicy = mongoose.models.HisVersionSourcePolicy
  || mongoose.model('HisVersionSourcePolicy', hisVersionSourcePolicySchema)
