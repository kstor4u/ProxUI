import { Types } from 'mongoose'
import { ApplicationDeploymentTemplate } from '../models/ApplicationDeploymentTemplate.js'
import { buildApplicationDeploymentTemplate } from './application-template.js'

export type ApplicationTemplateListFilters = {
  q?: string
  appId?: string
  trustState?: 'unverified' | 'trusted' | 'rejected'
  limit: number
  offset: number
}

export async function listApplicationDeploymentTemplates(ownerId: string, filters: ApplicationTemplateListFilters) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid template owner')
  const query: Record<string, unknown> = { ownerId }
  if (filters.appId) query.appId = filters.appId
  if (filters.trustState) query.trustState = filters.trustState
  if (filters.q) {
    const escaped = filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 80)
    query.$or = [
      { templateId: { $regex: escaped, $options: 'i' } },
      { appId: { $regex: escaped, $options: 'i' } },
    ]
  }
  const [templates, total] = await Promise.all([
    ApplicationDeploymentTemplate.find(query)
      .select('-ownerId -createdBy')
      .sort({ appId: 1, templateId: 1, appVersion: -1 })
      .skip(filters.offset)
      .limit(filters.limit)
      .lean(),
    ApplicationDeploymentTemplate.countDocuments(query),
  ])
  return { templates, total, limit: filters.limit, offset: filters.offset }
}

export async function createApplicationDeploymentTemplate(ownerId: string, actorId: string, input: unknown) {
  if (![ownerId, actorId].every(Types.ObjectId.isValid)) throw new Error('Invalid template identity')
  const template = buildApplicationDeploymentTemplate(input)
  return ApplicationDeploymentTemplate.create({ ...template, ownerId, createdBy: actorId })
}


export async function decideApplicationDeploymentTemplateTrust(input: {
  ownerId: string
  templateId: string
  appVersion: string
  specDigest: string
  decision: 'trust' | 'reject'
}) {
  if (!Types.ObjectId.isValid(input.ownerId)
    || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(input.templateId)
    || !/^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$/.test(input.appVersion)
    || !/^[a-f0-9]{64}$/.test(input.specDigest)
    || !['trust', 'reject'].includes(input.decision)) throw new Error('Invalid template trust decision')
  return ApplicationDeploymentTemplate.findOneAndUpdate({
    ownerId: input.ownerId,
    templateId: input.templateId,
    appVersion: input.appVersion,
    specDigest: input.specDigest,
  }, {
    $set: { trustState: input.decision === 'trust' ? 'trusted' : 'rejected' },
  }, { new: true, runValidators: true }).select('-ownerId -createdBy').lean()
}
