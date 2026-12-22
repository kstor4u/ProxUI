import { Types } from 'mongoose'
import { ApplicationCatalogEntry } from '../../models/ApplicationCatalogEntry.js'
import { hisServices, type HisService } from './catalog.js'

export type HisCatalogComparisonStatus =
  | 'matched' | 'missing-in-proxui' | 'untrusted' | 'rejected'
  | 'guest-type-mismatch' | 'dependency-mismatch'

export type ProxUICatalogComparisonEntry = {
  appId: string
  version: string
  trustState: 'unverified' | 'trusted' | 'rejected'
  guestTypes: Array<'qemu' | 'lxc'>
  dependencies: Array<{ appId: string; versionConstraint: string }>
  sourceKind: string
  executionAvailable: false
}

function expectedGuestTypes(service: HisService, services: HisService[]): Array<'qemu' | 'lxc'> {
  if (service.kind === 'ct' || service.kind === 'dynamic') return ['lxc']
  if (service.kind === 'vm') return ['qemu']
  if (service.kind === 'embedded' && service.guestId !== undefined) {
    const parent = services.find((candidate) => candidate.guestId === service.guestId && (candidate.kind === 'ct' || candidate.kind === 'vm'))
    if (parent?.kind === 'ct') return ['lxc']
    if (parent?.kind === 'vm') return ['qemu']
  }
  return []
}

export function buildHisCatalogComparison(input: {
  services: HisService[]
  entries: ProxUICatalogComparisonEntry[]
}) {
  const serviceIds = new Set(input.services.map((service) => service.id))
  const byAppId = new Map<string, ProxUICatalogComparisonEntry[]>()
  for (const entry of input.entries) byAppId.set(entry.appId, [...(byAppId.get(entry.appId) ?? []), entry])

  const services = input.services.map((service) => {
    const entries = byAppId.get(service.id) ?? []
    if (!entries.length) return {
      serviceId: service.id, serviceName: service.name, status: 'missing-in-proxui' as const,
      expectedGuestTypes: expectedGuestTypes(service, input.services), catalogVersions: [],
      executionAvailable: false as const,
    }
    const trusted = entries.filter((entry) => entry.trustState === 'trusted')
    if (!trusted.length) return {
      serviceId: service.id, serviceName: service.name,
      status: entries.some((entry) => entry.trustState === 'rejected') ? 'rejected' as const : 'untrusted' as const,
      expectedGuestTypes: expectedGuestTypes(service, input.services),
      catalogVersions: entries.map((entry) => ({ version: entry.version, trustState: entry.trustState, sourceKind: entry.sourceKind })),
      executionAvailable: false as const,
    }
    const expected = expectedGuestTypes(service, input.services)
    const guestCompatible = !expected.length || trusted.some((entry) => expected.some((guestType) => entry.guestTypes.includes(guestType)))
    const hisDependencies = [...service.prerequisites].sort()
    const dependencyCompatible = trusted.some((entry) =>
      JSON.stringify([...entry.dependencies.map((dependency) => dependency.appId)].sort()) === JSON.stringify(hisDependencies),
    )
    const status: HisCatalogComparisonStatus = !guestCompatible ? 'guest-type-mismatch'
      : !dependencyCompatible ? 'dependency-mismatch' : 'matched'
    return {
      serviceId: service.id, serviceName: service.name, status, expectedGuestTypes: expected,
      hisDependencies,
      catalogVersions: entries.map((entry) => ({
        version: entry.version, trustState: entry.trustState, sourceKind: entry.sourceKind,
        guestTypes: entry.guestTypes, dependencies: entry.dependencies.map((dependency) => dependency.appId).sort(),
      })),
      executionAvailable: false as const,
    }
  })
  const proxuiOnly = input.entries.filter((entry) => !serviceIds.has(entry.appId)).map((entry) => ({
    appId: entry.appId, version: entry.version, trustState: entry.trustState, sourceKind: entry.sourceKind,
    executionAvailable: false as const,
  }))
  return {
    schemaVersion: 1 as const,
    generatedAt: new Date().toISOString(),
    services,
    proxuiOnly,
    summary: {
      matched: services.filter((item) => item.status === 'matched').length,
      missingInProxui: services.filter((item) => item.status === 'missing-in-proxui').length,
      untrusted: services.filter((item) => item.status === 'untrusted' || item.status === 'rejected').length,
      incompatible: services.filter((item) => item.status === 'guest-type-mismatch' || item.status === 'dependency-mismatch').length,
      proxuiOnly: proxuiOnly.length,
    },
    executionAvailable: false as const,
  }
}

/** Owner-scoped, read-only comparison. It never changes trust or catalog records. */
export async function getHisCatalogComparison(ownerId: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid HIS catalog comparison owner')
  const entries = await ApplicationCatalogEntry.find({ ownerId })
    .select('appId version trustState guestTypes dependencies source.kind executionAvailable')
    .sort({ appId: 1, version: 1 })
    .lean()
  return buildHisCatalogComparison({
    services: hisServices,
    entries: entries.map((entry) => ({
      appId: entry.appId,
      version: entry.version,
      trustState: entry.trustState,
      guestTypes: entry.guestTypes,
      dependencies: entry.dependencies,
      sourceKind: entry.source.kind,
      executionAvailable: false,
    })),
  })
}
