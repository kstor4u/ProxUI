import mongoose, { type InferSchemaType } from 'mongoose'

const hisAdapterTrustKeySchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  keyId: { type: String, required: true, immutable: true, match: /^[a-z0-9][a-z0-9._-]{0,63}$/ },
  instanceId: { type: String, required: true, maxlength: 128, immutable: true },
  target: {
    serverId: { type: String, required: true, maxlength: 128, immutable: true },
    guestType: { type: String, enum: ['qemu', 'lxc'], required: true, immutable: true },
    guestId: { type: Number, required: true, min: 100, max: 999999999, immutable: true },
    instanceId: { type: String, required: true, maxlength: 128, immutable: true },
  },
  publicKeyPem: { type: String, required: true, maxlength: 4096, immutable: true, select: false },
  fingerprint: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  status: { type: String, enum: ['pending', 'active', 'revoked'], required: true, default: 'pending' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  approvedAt: { type: Date, default: null },
  revokedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  revokedAt: { type: Date, default: null },
  expiresAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false, minimize: false, strict: 'throw' })

hisAdapterTrustKeySchema.index({ ownerId: 1, keyId: 1 }, { unique: true })
hisAdapterTrustKeySchema.index({ ownerId: 1, instanceId: 1, status: 1 }, { unique: true, partialFilterExpression: { status: 'active' } })

export type HisAdapterTrustKeyDocument = InferSchemaType<typeof hisAdapterTrustKeySchema>
export const HisAdapterTrustKey = mongoose.models.HisAdapterTrustKey
  || mongoose.model('HisAdapterTrustKey', hisAdapterTrustKeySchema)
