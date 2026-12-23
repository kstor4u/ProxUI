import mongoose, { type InferSchemaType } from 'mongoose'

const hisOperatorChangePlanDraftSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, required: true },
  previewId: { type: String, required: true, maxlength: 320 },
  findingId: { type: String, required: true, maxlength: 256 },
  serviceId: { type: String, required: true, maxlength: 64 },
  kind: { type: String, enum: ['dns-record-review', 'tls-san-review', 'route-owner-review'], required: true },
  idempotencyKey: { type: String, required: true, minlength: 8, maxlength: 128 },
  planDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  sourceJobId: { type: String, match: /^[0-9a-f-]{36}$/, immutable: true },
  routeSnapshotDigest: { type: String, match: /^[a-f0-9]{64}$/, immutable: true },
  sourceObservedAt: { type: Date, immutable: true },
  sourceReviewedAt: { type: Date, immutable: true },
  proposal: { type: mongoose.Schema.Types.Mixed, required: true },
  preconditions: { type: [String], required: true, maxlength: 12 },
  impacts: { type: [String], required: true, maxlength: 8 },
  rollback: { type: String, required: true, maxlength: 500 },
  status: { type: String, enum: ['draft', 'approved-for-manual-review', 'rejected', 'withdrawn', 'stale'], required: true, default: 'draft' },
  staleReason: { type: String, enum: ['observation-missing', 'observation-stale', 'observation-superseded', 'review-missing', 'snapshot-changed'], default: undefined },
  staleAt: { type: Date, default: undefined },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, default: undefined },
  reviewedAt: { type: Date, default: undefined },
  executionAvailable: { type: Boolean, required: true, default: false, immutable: true },
  expiresAt: { type: Date, required: true },
}, { timestamps: true, versionKey: false, minimize: false })

hisOperatorChangePlanDraftSchema.index({ ownerId: 1, previewId: 1, idempotencyKey: 1 }, { unique: true })
hisOperatorChangePlanDraftSchema.index({ ownerId: 1, status: 1, createdAt: -1 })
hisOperatorChangePlanDraftSchema.index({ ownerId: 1, createdAt: -1 })
hisOperatorChangePlanDraftSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export type HisOperatorChangePlanDraftDocument = InferSchemaType<typeof hisOperatorChangePlanDraftSchema>
export const HisOperatorChangePlanDraft = mongoose.models.HisOperatorChangePlanDraft
  || mongoose.model('HisOperatorChangePlanDraft', hisOperatorChangePlanDraftSchema)
