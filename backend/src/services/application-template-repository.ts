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
