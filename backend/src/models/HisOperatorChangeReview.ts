import mongoose, { type InferSchemaType } from 'mongoose'

const hisOperatorChangeReviewSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  previewId: { type: String, required: true, minlength: 1, maxlength: 320, match: /^[A-Za-z0-9:._*|\/-]+$/ },
  findingId: { type: String, required: true, minlength: 1, maxlength: 256, match: /^[A-Za-z0-9:._*|\/-]+$/ },
  serviceId: { type: String, required: true, maxlength: 64 },
  kind: { type: String, enum: ['dns-record-review', 'tls-san-review', 'route-owner-review'], required: true },
  decision: { type: String, enum: ['needs_evidence', 'accepted_for_planning', 'rejected'], required: true },
  evidence: { type: String, required: true, maxlength: 256 },
  sourceJobId: { type: String, required: true, match: /^[0-9a-f-]{36}$/ },
  routeSnapshotDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true },
  reviewedAt: { type: Date, required: true },
}, { timestamps: true, versionKey: false, minimize: false })

hisOperatorChangeReviewSchema.index({ ownerId: 1, previewId: 1 }, { unique: true })
hisOperatorChangeReviewSchema.index({ ownerId: 1, reviewedAt: -1 })

export type HisOperatorChangeReviewDocument = InferSchemaType<typeof hisOperatorChangeReviewSchema>
export const HisOperatorChangeReview = mongoose.models.HisOperatorChangeReview
  || mongoose.model('HisOperatorChangeReview', hisOperatorChangeReviewSchema)
