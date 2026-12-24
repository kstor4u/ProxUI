import mongoose, { type InferSchemaType } from 'mongoose'

const resourceProfileSchema = new mongoose.Schema({
  vcpu: { type: Number, required: true, min: 1, max: 256 },
  memoryMiB: { type: Number, required: true, min: 128, max: 1048576 },
  diskGiB: { type: Number, required: true, min: 1, max: 1048576 },
}, { _id: false })

const catalogSignatureSchema = new mongoose.Schema({
  keyId: { type: String, required: true, maxlength: 64, match: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ },
  signature: { type: String, required: true, maxlength: 88 },
  signedAt: { type: String, required: true, maxlength: 64 },
}, { _id: false })

const applicationCatalogEntrySchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  schemaVersion: { type: Number, required: true, enum: [1], immutable: true },
  appId: { type: String, required: true, maxlength: 96, match: /^[a-z0-9][a-z0-9.-]{0,95}$/, immutable: true },
  version: { type: String, required: true, maxlength: 128, match: /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/, immutable: true },
  displayName: { type: String, required: true, minlength: 1, maxlength: 120 },
  publisher: { type: String, required: true, minlength: 1, maxlength: 120 },
  license: { type: String, required: true, minlength: 1, maxlength: 64 },
  categories: [{ type: String, maxlength: 48 }],
  architectures: [{ type: String, enum: ['amd64', 'arm64'] }],
  guestTypes: [{ type: String, enum: ['qemu', 'lxc'] }],
  resources: {
    minimum: { type: resourceProfileSchema, required: true },
    recommended: { type: resourceProfileSchema, required: true },
  },
  compatibility: {
    minProxmoxVersion: { type: String, maxlength: 32, match: /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/ },
    maxProxmoxVersionExclusive: { type: String, maxlength: 32, match: /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/ },
    requiredStorageTypes: [{ type: String, maxlength: 64 }],
    requiredBridges: [{ type: String, maxlength: 64 }],
  },
  dependencies: [{
    appId: { type: String, required: true, maxlength: 96, match: /^[a-z0-9][a-z0-9.-]{0,95}$/ },
    versionConstraint: { type: String, required: true, maxlength: 128, match: /^(?:\\*|(?:\\^|~|>=|<=|>|<)?(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*))$/ },
  }],
  documentationUrl: { type: String, required: true, maxlength: 2048 },
  source: {
    kind: { type: String, enum: ['his-manifest', 'github-release', 'oci-image', 'apt-package', 'local'], required: true },
    locator: { type: String, required: true, maxlength: 200 },
    digest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  },
  definitionDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
  signature: { type: catalogSignatureSchema, required: false },
  trustState: { type: String, enum: ['unverified', 'trusted', 'rejected'], required: true, default: 'unverified' },
  executionAvailable: { type: Boolean, required: true, default: false, immutable: true },
}, { timestamps: true, versionKey: false, minimize: false })

applicationCatalogEntrySchema.index({ ownerId: 1, appId: 1, version: 1 }, { unique: true })
applicationCatalogEntrySchema.index({ ownerId: 1, trustState: 1, updatedAt: -1 })

export type ApplicationCatalogEntryDocument = InferSchemaType<typeof applicationCatalogEntrySchema>
export const ApplicationCatalogEntry = mongoose.models.ApplicationCatalogEntry
  || mongoose.model('ApplicationCatalogEntry', applicationCatalogEntrySchema)
