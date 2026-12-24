import mongoose, { type InferSchemaType } from 'mongoose'

const proxmoxMutationSchema = new mongoose.Schema({
  operationId: { type: String, required: true, immutable: true, unique: true, maxlength: 36 },
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  serverId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  route: { type: String, required: true, immutable: true, maxlength: 160 },
  keyHash: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  requestDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
  operation: { type: String, required: true, immutable: true, maxlength: 80 },
  target: {
    node: { type: String, required: true, maxlength: 64 },
    guestType: { type: String, enum: ['qemu', 'lxc'], required: true },
    guestId: { type: Number, required: true, min: 100 },
  },
  state: { type: String, enum: ['reserved', 'dispatching', 'succeeded', 'rejected', 'unknown'], required: true, default: 'reserved' },
  dispatchStartedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  responseStatus: { type: Number, min: 100, max: 599, default: null },
  taskId: { type: String, maxlength: 255, default: null },
  errorCode: { type: String, maxlength: 80, default: null },
  reconciliation: {
    effectState: { type: String, enum: ['verified_complete', 'verified_no_effect'], default: null },
    evidenceRef: { type: String, maxlength: 512, default: null },
    evidenceDigest: { type: String, match: /^[a-f0-9]{64}$/, default: null },
    note: { type: String, maxlength: 1000, default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    reviewedAt: { type: Date, default: null },
  },
}, { timestamps: true, versionKey: false, strict: 'throw' })

proxmoxMutationSchema.index(
  { ownerId: 1, serverId: 1, route: 1, keyHash: 1 },
  { unique: true, name: 'uniq_proxmox_mutation_scope_key' },
)
proxmoxMutationSchema.index({ ownerId: 1, serverId: 1, state: 1, dispatchStartedAt: -1 }, { name: 'proxmox_mutations_owner_server_state' })
proxmoxMutationSchema.index({ ownerId: 1, createdAt: -1 }, { name: 'proxmox_mutations_owner_created' })

export type ProxmoxMutationDocument = InferSchemaType<typeof proxmoxMutationSchema>
export const ProxmoxMutation = mongoose.models.ProxmoxMutation
  || mongoose.model('ProxmoxMutation', proxmoxMutationSchema)
