import mongoose, { type InferSchemaType } from 'mongoose'

const proxmoxTaskSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  serverId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  node: { type: String, required: true, maxlength: 64 },
  taskId: { type: String, required: true, maxlength: 255 },
  guestType: { type: String, enum: ['qemu', 'lxc'], required: true },
  vmid: { type: Number, required: true, min: 100 },
  action: { type: String, enum: ['start', 'shutdown', 'reboot', 'snapshot-create', 'snapshot-delete', 'snapshot-rollback', 'backup-create', 'backup-restore', 'create'], required: true },
  status: { type: String, enum: ['running', 'stopped', 'unknown'], default: 'running' },
  exitStatus: { type: String, maxlength: 255, default: null },
  startedAt: { type: Date, default: Date.now },
  finishedAt: { type: Date, default: null },
  lastCheckedAt: { type: Date, default: null },
  notificationEligibleAt: { type: Date, default: null },
  notificationSentAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false })

proxmoxTaskSchema.index({ serverId: 1, taskId: 1 }, { unique: true })
proxmoxTaskSchema.index({ ownerId: 1, createdAt: -1 })

export type ProxmoxTaskDocument = InferSchemaType<typeof proxmoxTaskSchema>
export const ProxmoxTask = mongoose.models.ProxmoxTask || mongoose.model('ProxmoxTask', proxmoxTaskSchema)
