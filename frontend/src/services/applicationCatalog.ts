import { api } from './api'

export type ApplicationCatalogTrust = 'unverified' | 'trusted' | 'rejected'
export type ApplicationCatalogEntry = {
  appId: string
  version: string
  displayName: string
  publisher: string
  license: string
  categories: string[]
  architectures: string[]
  guestTypes: string[]
  resources: {
    minimum: { vcpu: number; memoryMiB: number; diskGiB: number }
    recommended: { vcpu: number; memoryMiB: number; diskGiB: number }
  }
  compatibility: {
    minProxmoxVersion?: string
    maxProxmoxVersionExclusive?: string
    requiredStorageTypes: string[]
    requiredBridges: string[]
  }
  dependencies: Array<{ appId: string; versionConstraint: string }>
  documentationUrl: string
  source: { kind: string; locator: string; digest: string }
  definitionDigest: string
  trustState: ApplicationCatalogTrust
  executionAvailable: false
}
export type ApplicationCatalogResponse = {
  entries: ApplicationCatalogEntry[]
  total: number
  categories: string[]
  limit: number
  offset: number
}
export type ApplicationCatalogFilters = {
  q?: string
  category?: string
  trustState?: ApplicationCatalogTrust
  limit?: number
  offset?: number
}

export function buildApplicationCatalogQuery(filters: ApplicationCatalogFilters = {}): string {
  const params = new URLSearchParams()
  if (filters.q?.trim()) params.set('q', filters.q.trim().slice(0, 80))
  if (filters.category) params.set('category', filters.category)
  if (filters.trustState) params.set('trustState', filters.trustState)
  params.set('limit', String(filters.limit ?? 50))
  params.set('offset', String(filters.offset ?? 0))
  return params.toString()
}

export async function listApplicationCatalogEntries(filters: ApplicationCatalogFilters = {}) {
  const query = buildApplicationCatalogQuery(filters)
  const response = await api.get<ApplicationCatalogResponse>('/catalog/applications?' + query)
  return response.data
}

export type ApplicationCatalogFavorite = { appId: string; version: string; createdAt?: string }

export async function listApplicationCatalogFavorites() {
  const response = await api.get<{ favorites: ApplicationCatalogFavorite[] }>('/catalog/applications/favorites')
  return response.data.favorites
}

export async function addApplicationCatalogFavorite(appId: string, version: string) {
  const response = await api.put<{ favorite: ApplicationCatalogFavorite }>(
    '/catalog/applications/' + encodeURIComponent(appId) + '/' + encodeURIComponent(version) + '/favorite',
  )
  return response.data.favorite
}

export async function removeApplicationCatalogFavorite(appId: string, version: string) {
  await api.delete('/catalog/applications/' + encodeURIComponent(appId) + '/' + encodeURIComponent(version) + '/favorite')
}
