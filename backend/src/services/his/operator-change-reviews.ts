import { Types } from 'mongoose'
import { z } from 'zod'
import { HisOperatorChangeReview } from '../../models/HisOperatorChangeReview.js'
import { HisStatusObservation } from '../../models/HisStatusObservation.js'

export const hisOperatorChangeReviewInputSchema = z.object({
  previewId: z.string().min(1).max(320).regex(/^[A-Za-z0-9:._*|\/-]+$/),
  findingId: z.string().min(1).max(256).regex(/^[A-Za-z0-9:._*|\/-]+$/),
  serviceId: z.string().min(1).max(64),
  kind: z.enum(['dns-record-review', 'tls-san-review', 'route-owner-review']),
  decision: z.enum(['needs_evidence', 'accepted_for_planning', 'rejected']),
  evidence: z.string().min(1).max(256),
  sourceJobId: z.string().uuid(),
}).strict()

export async function listHisOperatorChangeReviews(ownerId: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid operator change review owner')
  return HisOperatorChangeReview.find({ ownerId })
    .select('previewId findingId serviceId kind decision evidence sourceJobId routeSnapshotDigest reviewedAt')
    .sort({ reviewedAt: -1 }).lean()
}

export async function saveHisOperatorChangeReview(input: {
  ownerId: string
  actorId: string
  review: unknown
}) {
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)) throw new Error('Invalid operator change review identity')
  const parsed = hisOperatorChangeReviewInputSchema.safeParse(input.review)
  if (!parsed.success) throw new Error('Invalid operator change review')
  const observation = await HisStatusObservation.findOne({ ownerId: input.ownerId, serviceId: 'swag' })
    .sort({ observedAt: -1 }).lean()
  const observedAt = observation?.observedAt instanceof Date
    ? observation.observedAt : new Date(observation?.observedAt ?? Number.NaN)
  if (observation?.jobId !== parsed.data.sourceJobId
    || !observation?.routeSnapshotDigest || !/^[a-f0-9]{64}$/.test(observation.routeSnapshotDigest)
    || !Number.isFinite(observedAt.getTime()) || Date.now() < observedAt.getTime()
    || Date.now() - observedAt.getTime() > 5 * 60 * 1000) {
    throw new Error('The SWAG observation changed since this preview or is missing/stale; refresh the preview before review')
  }
  const reviewedAt = new Date()
  const filter = { ownerId: input.ownerId, previewId: parsed.data.previewId }
  const update = { $set: { ...parsed.data, ownerId: input.ownerId, actorId: input.actorId, reviewedAt, routeSnapshotDigest: observation.routeSnapshotDigest } }
  try {
    return await HisOperatorChangeReview.findOneAndUpdate(
      filter, update, { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    ).select('previewId findingId serviceId kind decision evidence routeSnapshotDigest reviewedAt').lean()
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
    return HisOperatorChangeReview.findOneAndUpdate(filter, update, { new: true, runValidators: true })
      .select('previewId findingId serviceId kind decision evidence routeSnapshotDigest reviewedAt').lean()
  }
}
