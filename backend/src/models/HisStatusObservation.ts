import { Schema, model, models, type InferSchemaType } from 'mongoose'

const hisStatusObservationSchema = new Schema({
  ownerId: { type: Schema.Types.ObjectId, required: true },
  jobId: { type: String, required: true, match: /^[0-9a-f-]{36}$/ },
  serviceId: { type: String, required: true, maxlength: 64 },
  guestId: { type: Number, required: true, min: 100, max: 999 },
  state: { type: String, enum: ['running', 'stopped', 'degraded', 'not_found', 'unknown', 'failed'], required: true },
  components: [{
    name: { type: String, required: true, maxlength: 64 },
    state: { type: String, enum: ['running', 'stopped', 'degraded', 'not_found', 'unknown', 'failed'], required: true },
  }],
  observedAt: { type: Date, required: true },
  routeInventoryStatus: { type: String, enum: ['complete', 'partial', 'unavailable'] },
  routeSnapshotDigest: { type: String, match: /^[a-f0-9]{64}$/ },
  routeSnapshotDigest: { type: String, match: /^[a-f0-9]{64}$/ },
  routeCount: { type: Number, min: 0, max: 64 },
  uncoveredRouteCount: { type: Number, min: 0, max: 64 },
  unknownRouteCount: { type: Number, min: 0, max: 64 },
  unresolvedDnsRouteCount: { type: Number, min: 0, max: 64 },
  unknownDnsRouteCount: { type: Number, min: 0, max: 64 },
  certificateCount: { type: Number, min: 0, max: 32 },
  expiredCertificateCount: { type: Number, min: 0, max: 32 },
}, { timestamps: true, versionKey: false, minimize: false })

hisStatusObservationSchema.index({ ownerId: 1, jobId: 1 }, { unique: true })
hisStatusObservationSchema.index({ ownerId: 1, serviceId: 1, observedAt: -1 })

export type HisStatusObservationDocument = InferSchemaType<typeof hisStatusObservationSchema>
export const HisStatusObservation = models.HisStatusObservation
  || model('HisStatusObservation', hisStatusObservationSchema)
