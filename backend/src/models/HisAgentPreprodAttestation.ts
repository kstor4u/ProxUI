import mongoose, { type InferSchemaType } from 'mongoose'

const hisAgentPreprodCheckSchema = new mongoose.Schema({
  id: { type: String, required: true, immutable: true, maxlength: 64, match: /^[a-z0-9][a-z0-9.-]*$/ },
  status: { type: String, enum: ['passed', 'failed'], required: true, immutable: true },
  evidenceDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
}, { _id: false, strict: 'throw' })

const hisAgentPreprodAttestationSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  instanceId: { type: String, required: true, immutable: true, maxlength: 128 },
  runId: { type: String, required: true, immutable: true, match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i },
  environmentType: { type: String, enum: ['disposable'], required: true, immutable: true },
  target: {
    serverId: { type: String, required: true, immutable: true, maxlength: 128 },
    guestType: { type: String, enum: ['qemu', 'lxc'], required: true, immutable: true },
    guestId: { type: Number, required: true, min: 100, max: 999999999, immutable: true },
    instanceId: { type: String, required: true, immutable: true, maxlength: 128 },
  },
  agentVersion: { type: String, required: true, immutable: true, maxlength: 64 },
  protocolVersion: { type: Number, enum: [1], required: true, immutable: true },
  proxmoxVersion: { type: String, required: true, immutable: true, maxlength: 32 },
  checks: { type: [hisAgentPreprodCheckSchema], required: true, immutable: true, validate: (value: unknown[]) => value.length === 16 },
  keyFingerprint: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  bundleDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  runnerKeyId: { type: String, required: true, immutable: true, maxlength: 64, match: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ },
  runnerSignature: { type: String, required: true, immutable: true, match: /^[A-Za-z0-9_-]{86}$/ },
  attestationDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  submittedBy: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  status: { type: String, enum: ['submitted', 'approved', 'rejected', 'revoked'], required: true, default: 'submitted' },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  reviewedAt: { type: Date, default: null },
  expiresAt: { type: Date, default: null },
  revokedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  revokedAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false, minimize: false, strict: 'throw' })

hisAgentPreprodAttestationSchema.index({ ownerId: 1, instanceId: 1, runId: 1 }, { unique: true })
hisAgentPreprodAttestationSchema.index({ ownerId: 1, instanceId: 1, status: 1, expiresAt: 1 })

export type HisAgentPreprodAttestationDocument = InferSchemaType<typeof hisAgentPreprodAttestationSchema>
export const HisAgentPreprodAttestation = mongoose.models.HisAgentPreprodAttestation
  || mongoose.model('HisAgentPreprodAttestation', hisAgentPreprodAttestationSchema)
