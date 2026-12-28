import mongoose, { type Model } from 'mongoose'

interface RemoteAccessStateRecord {
  key: 'proxui'
  enabled: boolean
}

const remoteAccessStateSchema = new mongoose.Schema<RemoteAccessStateRecord>({
  key: { type: String, enum: ['proxui'], required: true, unique: true, default: 'proxui' },
  enabled: { type: Boolean, required: true, default: false },
}, { timestamps: true, versionKey: false })

export const RemoteAccessState = (mongoose.models.RemoteAccessState as Model<RemoteAccessStateRecord> | undefined)
  ?? mongoose.model<RemoteAccessStateRecord>('RemoteAccessState', remoteAccessStateSchema)
