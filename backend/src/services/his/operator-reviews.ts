import { Types } from 'mongoose'
import { z } from 'zod'
import { HisOperatorReview } from '../../models/HisOperatorReview.js'

export const hisOperatorReviewInputSchema = z.object({
  findingId: z.string().min(1).max(256).regex(/^[A-Za-z0-9:._*|\/-]+$/),
  severity: z.enum(['critical', 'warning', 'info']),
  serviceId: z.string().min(1).max(64),
  message: z.string().min(1).max(200),
  detail: z.string().max(256).optional(),
  recommendation: z.string().min(1).max(500),
}).strict()

export async function listHisOperatorReviews(ownerId: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid owner id')
  return HisOperatorReview.find({ ownerId }).select('findingId severity serviceId message detail recommendation reviewedAt').sort({ reviewedAt: -1 }).lean()
}

export async function acknowledgeHisOperatorFinding(input: {
  ownerId: string
  actorId: string
  finding: unknown
}) {
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)) throw new Error('Invalid operator review identity')
  const parsed = hisOperatorReviewInputSchema.safeParse(input.finding)
  if (!parsed.success) throw new Error('Invalid operator finding')
  const reviewedAt = new Date()
  const filter = { ownerId: input.ownerId, findingId: parsed.data.findingId }
  const update = { $set: { ...parsed.data, ownerId: input.ownerId, actorId: input.actorId, reviewedAt } }
  try {
    return await HisOperatorReview.findOneAndUpdate(
      filter,
      update,
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    ).select('findingId severity serviceId message detail recommendation reviewedAt').lean()
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
    return HisOperatorReview.findOneAndUpdate(
      filter,
      update,
      { new: true, runValidators: true },
    ).select('findingId severity serviceId message detail recommendation reviewedAt').lean()
  }
}
