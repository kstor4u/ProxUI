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
  const [entries, total, categoryValues] = await Promise.all([
    ApplicationCatalogEntry.find(query)
      .select('-ownerId -createdBy -signature.signature')
      .sort({ appId: 1, version: -1 })
      .skip(filters.offset)
      .limit(filters.limit)
      .lean(),
    ApplicationCatalogEntry.countDocuments(query),
    ApplicationCatalogEntry.distinct('categories', { ownerId }),
  ])
  const categories = [...new Set(categoryValues.filter((value): value is string => typeof value === 'string'))].sort()
  return { entries, total, categories, limit: filters.limit, offset: filters.offset }
}

export async function createApplicationCatalogEntry(ownerId: string, actorId: string, input: unknown) {
  if (![ownerId, actorId].every(Types.ObjectId.isValid)) throw new Error('Invalid application catalog identity')
  const entry = buildApplicationCatalogEntry(input)
  return ApplicationCatalogEntry.create({ ...entry, ownerId, createdBy: actorId })
}

import { verifyApplicationCatalogSignature, type ApplicationCatalogSignature } from './application-catalog-signature.js'

export class ApplicationCatalogSignatureError extends Error {
  constructor(public readonly code: 'not_found' | 'conflict', message: string) {
    super(message)
    this.name = 'ApplicationCatalogSignatureError'
  }
}

export async function verifyAndStoreApplicationCatalogSignature(input: {
  ownerId: string
  appId: string
  version: string
  signature: ApplicationCatalogSignature
  trustedKeys: Record<string, string>
  now?: Date
}) {
  if (!Types.ObjectId.isValid(input.ownerId)) throw new Error('Invalid application catalog owner')
  const current = await ApplicationCatalogEntry.findOne({
    ownerId: input.ownerId, appId: input.appId, version: input.version,
  }).select('schemaVersion appId version definitionDigest').lean()
  if (!current) throw new ApplicationCatalogSignatureError('not_found', 'Application catalog entry not found.')
  const verification = verifyApplicationCatalogSignature({
    entry: {
      schemaVersion: current.schemaVersion as 1,
      appId: current.appId,
      version: current.version,
      definitionDigest: current.definitionDigest,
    },
    signature: input.signature,
    trustedKeys: input.trustedKeys,
    now: input.now,
  })
  const updated = await ApplicationCatalogEntry.findOneAndUpdate({
    ownerId: input.ownerId,
    appId: input.appId,
    version: input.version,
    definitionDigest: current.definitionDigest,
  }, {
    $set: { signature: input.signature, trustState: verification.trustState },
  }, { new: true, runValidators: true })
    .select('-ownerId -createdBy -signature.signature')
    .lean()
  if (!updated) throw new ApplicationCatalogSignatureError('conflict', 'Application catalog entry changed during signature verification.')
  return { entry: updated, verification }
}
