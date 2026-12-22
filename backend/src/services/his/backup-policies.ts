import { Types } from 'mongoose'
import { z } from 'zod'
import { HisBackupPolicy } from '../../models/HisBackupPolicy.js'
import { hisServices } from './catalog.js'

const serviceIds = new Set(hisServices.map((service) => service.id))

export const hisBackupPolicyInputSchema = z.object({
  serviceId: z.string().min(1).max(64).refine((value) => serviceIds.has(value)),
  enabled: z.boolean(),
  maxAgeDays: z.number().int().min(1).max(365),
  minimumArchives: z.number().int().min(1).max(100),
}).strict()

export async function listHisBackupPolicies(ownerId: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid owner id')
  return HisBackupPolicy.find({ ownerId })
    .select('serviceId enabled maxAgeDays minimumArchives updatedAt')
    .sort({ serviceId: 1 }).lean()
}

export async function saveHisBackupPolicy(input: {
  ownerId: string
  actorId: string
  policy: unknown
}) {
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)) throw new Error('Invalid backup policy identity')
  const parsed = hisBackupPolicyInputSchema.safeParse(input.policy)
  if (!parsed.success) throw new Error('Invalid HIS backup policy')
  const filter = { ownerId: input.ownerId, serviceId: parsed.data.serviceId }
  const update = {
    $set: { ...parsed.data, ownerId: input.ownerId, actorId: input.actorId, updatedAt: new Date() },
  }
  try {
    return await HisBackupPolicy.findOneAndUpdate(filter, update, {
      upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true,
    }).select('serviceId enabled maxAgeDays minimumArchives updatedAt').lean()
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
    return HisBackupPolicy.findOneAndUpdate(filter, update, {
      new: true, runValidators: true,
    }).select('serviceId enabled maxAgeDays minimumArchives updatedAt').lean()
  }
}
