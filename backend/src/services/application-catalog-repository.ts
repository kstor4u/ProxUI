import { Types } from 'mongoose'
import { ApplicationCatalogEntry } from '../models/ApplicationCatalogEntry.js'
import { buildApplicationCatalogEntry } from './application-catalog.js'

export type ApplicationCatalogListFilters = {
  q?: string
  category?: string
  trustState?: 'unverified' | 'trusted' | 'rejected'
  limit: number
  offset: number
}

export async function listApplicationCatalogEntries(ownerId: string, filters: ApplicationCatalogListFilters) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid application catalog owner')
  const query: Record<string, unknown> = { ownerId }
  if (filters.category) query.categories = filters.category
  if (filters.trustState) query.trustState = filters.trustState
  if (filters.q) {
    const escaped = filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 80)
    query.$or = [
      { appId: { $regex: escaped, $options: 'i' } },
      { displayName: { $regex: escaped, $options: 'i' } },
      { publisher: { $regex: escaped, $options: 'i' } },
    ]
  }
  const [entries, total] = await Promise.all([
    ApplicationCatalogEntry.find(query)
      .select('-ownerId -createdBy')
      .sort({ appId: 1, version: -1 })
      .skip(filters.offset)
      .limit(filters.limit)
      .lean(),
    ApplicationCatalogEntry.countDocuments(query),
  ])
  return { entries, total, limit: filters.limit, offset: filters.offset }
}

export async function createApplicationCatalogEntry(ownerId: string, actorId: string, input: unknown) {
  if (![ownerId, actorId].every(Types.ObjectId.isValid)) throw new Error('Invalid application catalog identity')
  const entry = buildApplicationCatalogEntry(input)
  return ApplicationCatalogEntry.create({ ...entry, ownerId, createdBy: actorId })
}
