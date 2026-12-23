import mongoose, { type InferSchemaType } from 'mongoose'

const hisBackupPolicySchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  serviceId: { type: String, required: true, maxlength: 64, match: /^[a-z0-9][a-z0-9-]{0,63}$/ },
  enabled: { type: Boolean, required: true, default: true },
  maxAgeDays: { type: Number, required: true, min: 1, max: 365 },
  minimumArchives: { type: Number, required: true, min: 1, max: 100 },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true },
  updatedAt: { type: Date, required: true },
}, { timestamps: true, versionKey: false, minimize: false })

hisBackupPolicySchema.index({ ownerId: 1, serviceId: 1 }, { unique: true })
hisBackupPolicySchema.index({ ownerId: 1, updatedAt: -1 })

export type HisBackupPolicyDocument = InferSchemaType<typeof hisBackupPolicySchema>
export const HisBackupPolicy = mongoose.models.HisBackupPolicy
  || mongoose.model('HisBackupPolicy', hisBackupPolicySchema)
