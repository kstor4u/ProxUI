import mongoose, { type InferSchemaType } from 'mongoose'

const applicationSecretSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  secretRef: { type: String, required: true, immutable: true, match: /^[0-9a-f-]{36}$/ },
  name: { type: String, required: true, maxlength: 96 },
  ciphertext: { type: String, required: true, select: false },
  iv: { type: String, required: true, select: false },
  authTag: { type: String, required: true, select: false },
  revokedAt: { type: Date, default: null },
}, {
  timestamps: true,
  versionKey: false,
  toJSON: { transform: (_document, value) => {
    Reflect.deleteProperty(value, 'ciphertext')
    Reflect.deleteProperty(value, 'iv')
    Reflect.deleteProperty(value, 'authTag')
    return value
  } },
  toObject: { transform: (_document, value) => {
    Reflect.deleteProperty(value, 'ciphertext')
    Reflect.deleteProperty(value, 'iv')
    Reflect.deleteProperty(value, 'authTag')
    return value
  } },
})

applicationSecretSchema.index({ ownerId: 1, secretRef: 1 }, { unique: true })
applicationSecretSchema.index({ ownerId: 1, name: 1, updatedAt: -1 })

export type ApplicationSecretDocument = InferSchemaType<typeof applicationSecretSchema>
export const ApplicationSecret = mongoose.models.ApplicationSecret
  || mongoose.model('ApplicationSecret', applicationSecretSchema)
