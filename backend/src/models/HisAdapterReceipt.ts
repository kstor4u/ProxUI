import mongoose, { type InferSchemaType } from 'mongoose'

const hisAdapterReceiptSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  protocolVersion: { type: Number, enum: [2], required: true, immutable: true },
  receiptId: { type: String, required: true, immutable: true, match: /^[0-9a-f-]{36}$/ },
  requestId: { type: String, required: true, immutable: true, match: /^[0-9a-f-]{36}$/ },
  nonce: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  adapterId: { type: String, required: true, immutable: true, maxlength: 96, match: /^[a-z0-9][a-z0-9.-]{0,95}$/ },
  adapterVersion: { type: String, required: true, immutable: true, maxlength: 128, match: /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/ },
  planDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  target: {
    serverId: { type: String, required: true, maxlength: 128 },
    guestType: { type: String, enum: ['qemu', 'lxc'], required: true },
    guestId: { type: Number, required: true, min: 100, max: 999999999 },
    instanceId: { type: String, required: true, maxlength: 128 },
  },
  effectState: { type: String, enum: ['not_started', 'verified_complete', 'ambiguous'], required: true, immutable: true },
  postconditions: [{
    _id: false,
    id: { type: String, required: true, maxlength: 96, match: /^[a-z0-9][a-z0-9.-]*$/ },
    status: { type: String, enum: ['passed', 'failed', 'unknown'], required: true },
    evidenceDigest: { type: String, match: /^[a-f0-9]{64}$/ },
  }],
  observedAt: { type: Date, required: true, immutable: true },
  signatureDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  expiresAt: { type: Date, required: true, immutable: true },
}, { timestamps: true, versionKey: false, minimize: false, strict: 'throw' })

hisAdapterReceiptSchema.index({ ownerId: 1, receiptId: 1 }, { unique: true })
hisAdapterReceiptSchema.index({ ownerId: 1, requestId: 1, protocolVersion: 1 }, { unique: true, partialFilterExpression: { protocolVersion: 2 } })
hisAdapterReceiptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export type HisAdapterReceiptDocument = InferSchemaType<typeof hisAdapterReceiptSchema>
export const HisAdapterReceipt = mongoose.models.HisAdapterReceipt
  || mongoose.model('HisAdapterReceipt', hisAdapterReceiptSchema)
