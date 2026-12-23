import mongoose, { type InferSchemaType } from 'mongoose'
import { hisRuntimeRegistryEntrySchema } from '../services/his/runtime.js'

const hisRuntimeRecordSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  serverId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServerConnection', required: true },
  instanceId: { type: String, required: true, trim: true, maxlength: 128 },
  entry: {
    type: mongoose.Schema.Types.Mixed,
    required: true,
    validate: {
      validator: (value: unknown) => hisRuntimeRegistryEntrySchema.safeParse(value).success,
      message: 'Invalid HIS runtime registry entry.',
    },
  },
}, { timestamps: true, versionKey: false, minimize: false })

// Instance IDs are unique within a Proxmox connection, not across all servers.
hisRuntimeRecordSchema.index({ serverId: 1, instanceId: 1 }, { unique: true })
hisRuntimeRecordSchema.index({ ownerId: 1, serverId: 1, updatedAt: -1 })

export type HisRuntimeRecordDocument = InferSchemaType<typeof hisRuntimeRecordSchema>
export const HisRuntimeRecord = mongoose.models.HisRuntimeRecord
  || mongoose.model('HisRuntimeRecord', hisRuntimeRecordSchema)
