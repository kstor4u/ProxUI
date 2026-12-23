import mongoose, { type InferSchemaType } from 'mongoose'

const hisBackupVerificationSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  snapshotDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  archive: {
    serverId: { type: String, required: true, maxlength: 128, immutable: true },
    node: { type: String, required: true, maxlength: 64, immutable: true },
    storage: { type: String, required: true, maxlength: 64, immutable: true },
    volid: { type: String, required: true, maxlength: 512, immutable: true },
    format: { type: String, maxlength: 32, immutable: true },
    size: { type: Number, min: 0, immutable: true },
    ctime: { type: Number, min: 0, immutable: true },
    vmid: { type: Number, min: 1, max: 999999999, immutable: true },
  },
  method: { type: String, enum: ['metadata-check', 'proxmox-verify', 'application-check', 'restore-test'], required: true, immutable: true },
  status: { type: String, enum: ['verified', 'failed', 'unknown'], required: true },
  evidenceLevel: { type: String, enum: ['present', 'metadata-valid', 'integrity-verified', 'application-consistent', 'restore-tested', 'unknown', 'failed'], required: true },
  observedAt: { type: Date, required: true },
  sourceTaskId: { type: String, maxlength: 128 },
  checks: [{ type: String, maxlength: 240 }],
  evidenceDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  expiresAt: { type: Date, required: true },
}, { timestamps: true, versionKey: false, minimize: false })

hisBackupVerificationSchema.pre('validate', function () {
  const expectedLevel: Record<string, string> = {
    'metadata-check': 'metadata-valid',
    'proxmox-verify': 'integrity-verified',
    'application-check': 'application-consistent',
    'restore-test': 'restore-tested',
  }
  if (this.status === 'verified' && this.evidenceLevel !== expectedLevel[this.method]) {
    this.invalidate('evidenceLevel', 'Verification method and evidence level do not match.')
  } else if (this.status === 'failed' && this.evidenceLevel !== 'failed') {
    this.invalidate('evidenceLevel', 'Failed verification must use the failed evidence level.')
  } else if (this.status === 'unknown' && this.evidenceLevel !== 'unknown') {
    this.invalidate('evidenceLevel', 'Unknown verification must use the unknown evidence level.')
  }
})

hisBackupVerificationSchema.index({ ownerId: 1, snapshotDigest: 1, method: 1, observedAt: -1 })
hisBackupVerificationSchema.index({ ownerId: 1, observedAt: -1 })
hisBackupVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export type HisBackupVerificationDocument = InferSchemaType<typeof hisBackupVerificationSchema>
export const HisBackupVerification = mongoose.models.HisBackupVerification
  || mongoose.model('HisBackupVerification', hisBackupVerificationSchema)
