import mongoose, { type InferSchemaType } from 'mongoose'

const applicationCatalogFavoriteSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  appId: { type: String, required: true, maxlength: 96, match: /^[a-z0-9][a-z0-9.-]{0,95}$/, immutable: true },
  version: { type: String, required: true, maxlength: 128, match: /^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$/, immutable: true },
}, { timestamps: true, versionKey: false })

applicationCatalogFavoriteSchema.index({ ownerId: 1, appId: 1, version: 1 }, { unique: true })
applicationCatalogFavoriteSchema.index({ ownerId: 1, createdAt: -1 })

export type ApplicationCatalogFavoriteDocument = InferSchemaType<typeof applicationCatalogFavoriteSchema>
export const ApplicationCatalogFavorite = mongoose.models.ApplicationCatalogFavorite
  || mongoose.model('ApplicationCatalogFavorite', applicationCatalogFavoriteSchema)
