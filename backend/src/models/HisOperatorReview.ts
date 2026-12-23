import mongoose, { type InferSchemaType } from 'mongoose'

const hisOperatorReviewSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  findingId: { type: String, required: true, minlength: 1, maxlength: 256, match: /^[A-Za-z0-9:._*|\/-]+$/ },
  severity: { type: String, enum: ['critical', 'warning', 'info'], required: true },
  serviceId: { type: String, required: true, maxlength: 64 },
  message: { type: String, required: true, maxlength: 200 },
  detail: { type: String, maxlength: 256 },
  recommendation: { type: String, required: true, maxlength: 500 },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true },
  reviewedAt: { type: Date, required: true },
}, { timestamps: true, versionKey: false, minimize: false })

hisOperatorReviewSchema.index({ ownerId: 1, findingId: 1 }, { unique: true })
hisOperatorReviewSchema.index({ ownerId: 1, reviewedAt: -1 })

export type HisOperatorReviewDocument = InferSchemaType<typeof hisOperatorReviewSchema>
export const HisOperatorReview = mongoose.models.HisOperatorReview
  || mongoose.model('HisOperatorReview', hisOperatorReviewSchema)
