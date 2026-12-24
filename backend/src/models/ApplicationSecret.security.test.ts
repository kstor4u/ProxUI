import mongoose, { type InferSchemaType } from 'mongoose'

const serverConnectionSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  baseUrl: { type: String, required: true, trim: true },
  username: { type: String, required: true, trim: true },
  tokenId: { type: String, required: true, trim: true },
  encryptedTokenSecret: { type: String, required: true, select: false },
  encryptionIv: { type: String, required: true, select: false },
  encryptionAuthTag: { type: String, required: true, select: false },
  lastCheckedAt: { type: Date, default: null },
  lastStatus: { type: String, enum: ['unknown', 'online', 'offline'], default: 'unknown' },
}, {
  timestamps: true,
  versionKey: false,
  toJSON: { transform: (_document, value) => {
    Reflect.deleteProperty(value, 'encryptedTokenSecret')
    Reflect.deleteProperty(value, 'encryptionIv')
    Reflect.deleteProperty(value, 'encryptionAuthTag')
    return value
  } },
  toObject: { transform: (_document, value) => {
    Reflect.deleteProperty(value, 'encryptedTokenSecret')
    Reflect.deleteProperty(value, 'encryptionIv')
    Reflect.deleteProperty(value, 'encryptionAuthTag')
    return value
  } },
})

serverConnectionSchema.index({ ownerId: 1, baseUrl: 1 }, { unique: true })

export type ServerConnectionDocument = InferSchemaType<typeof serverConnectionSchema>
export const ServerConnection = mongoose.models.ServerConnection
  || mongoose.model('ServerConnection', serverConnectionSchema)
