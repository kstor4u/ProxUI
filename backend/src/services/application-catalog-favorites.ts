import { Types } from 'mongoose'
import { ApplicationCatalogEntry } from '../models/ApplicationCatalogEntry.js'
import { ApplicationCatalogFavorite } from '../models/ApplicationCatalogFavorite.js'

const appIdPattern = /^[a-z0-9][a-z0-9.-]{0,95}$/
const versionPattern = /^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$/

function assertFavoriteInput(ownerId: string, appId?: string, version?: string) {
  if (!Types.ObjectId.isValid(ownerId) || (appId !== undefined && !appIdPattern.test(appId))
    || (version !== undefined && (!versionPattern.test(version) || !version.split('.').every((part) => Number.isSafeInteger(Number(part)))))) {
    throw new Error('Invalid application catalog favorite')
  }
}

export async function listApplicationCatalogFavorites(ownerId: string) {
  assertFavoriteInput(ownerId)
  return ApplicationCatalogFavorite.find({ ownerId })
    .select('appId version createdAt')
    .sort({ createdAt: -1, appId: 1, version: -1 })
    .lean()
}

export async function addApplicationCatalogFavorite(ownerId: string, appId: string, version: string) {
  assertFavoriteInput(ownerId, appId, version)
  const entry = await ApplicationCatalogEntry.findOne({ ownerId, appId, version }).select('_id').lean()
  if (!entry) throw new Error('Application catalog entry not found')
  try {
    await ApplicationCatalogFavorite.create({ ownerId, appId, version })
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
  }
  return { appId, version }
}

export async function removeApplicationCatalogFavorite(ownerId: string, appId: string, version: string) {
  assertFavoriteInput(ownerId, appId, version)
  const result = await ApplicationCatalogFavorite.deleteOne({ ownerId, appId, version })
  return result.deletedCount === 1
}
