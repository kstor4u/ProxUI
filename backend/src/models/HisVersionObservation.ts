import mongoose, { type InferSchemaType } from 'mongoose'

const hisVersionObservationSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  serviceId: { type: String, required: true, maxlength: 64, match: /^[a-z0-9][a-z0-9-]{0,63}$/ },
  sourceKind: { type: String, enum: ['his-manifest', 'github-release', 'oci-registry', 'apt-package', 'service-probe'], required: true, immutable: true },
  sourceId: { type: String, required: true, maxlength: 200, immutable: true },
  status: { type: String, enum: ['ok', 'source_error', 'unsupported'], required: true },
  value: { type: String, maxlength: 128, default: null },
  observedAt: { type: Date, required: true },
  maxAgeSeconds: { type: Number, required: true, min: 300, max: 2592000 },
  evidenceDigest: { type: String, match: /^[a-f0-9]{64}$/, default: null },
  errorCode: { type: String, enum: ['not_allowed', 'timeout', 'unavailable', 'invalid_response', 'too_large'], default: null },
}, { timestamps: true, versionKey: false, minimize: false })

hisVersionObservationSchema.index({ ownerId: 1, serviceId: 1, sourceKind: 1, sourceId: 1 }, { unique: true })
hisVersionObservationSchema.index({ ownerId: 1, observedAt: -1 })

export type HisVersionObservationDocument = InferSchemaType<typeof hisVersionObservationSchema>
export const HisVersionObservation = mongoose.models.HisVersionObservation
  || mongoose.model('HisVersionObservation', hisVersionObservationSchema)
