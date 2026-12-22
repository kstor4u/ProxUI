import { createHash } from 'node:crypto'
import { Types } from 'mongoose'
import { HisStatusObservation } from '../../models/HisStatusObservation.js'
import type { HisAgentJob, HisStatusServiceId } from './client.js'

function swagRouteSnapshotDigest(inventory: NonNullable<NonNullable<HisAgentJob['result']>['result']['routeInventory']>): string {
  const snapshot = {
    status: inventory.status,
    domains: [...inventory.domains].map((domain) => domain.toLowerCase()).sort(),
    routes: (inventory.routes ?? []).map((route) => ({
      domain: route.domain.toLowerCase(),
      serviceId: route.serviceId,
      certificateCoverage: route.certificateCoverage,
      dnsStatus: route.dnsStatus,
    })).sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0)
      || (String(a.serviceId) < String(b.serviceId) ? -1 : String(a.serviceId) > String(b.serviceId) ? 1 : 0)),
    certificates: inventory.certificates.map((certificate) => ({
      name: certificate.name.toLowerCase(),
      expiresAt: certificate.expiresAt,
      state: certificate.state,
      domains: [...(certificate.domains ?? [])].map((domain) => domain.toLowerCase()).sort(),
    })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  }
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
}

export async function recordHisStatusObservation(ownerId: string, job: HisAgentJob) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid owner id')
  if (job.status !== 'succeeded' || !job.result) return null
  const result = job.result.result
  const inventory = result.routeInventory
  const observation = {
    ownerId,
    jobId: job.jobId,
    serviceId: result.serviceId,
    guestId: result.guestId,
    state: result.state,
    components: result.components.map((component) => ({ name: component.name, state: component.state })),
    observedAt: new Date(result.observedAt),
    ...(inventory ? {
      routeInventoryStatus: inventory.status,
      routeSnapshotDigest: swagRouteSnapshotDigest(inventory),
      routeCount: inventory.routes?.length ?? inventory.domains.length,
      uncoveredRouteCount: inventory.routes?.filter((route) => route.certificateCoverage === 'not_covered').length ?? 0,
      unknownRouteCount: inventory.routes?.filter((route) => route.certificateCoverage === 'unknown').length ?? 0,
      unresolvedDnsRouteCount: inventory.routes?.filter((route) => route.dnsStatus === 'unresolved').length ?? 0,
      unknownDnsRouteCount: inventory.routes?.filter((route) => route.dnsStatus === 'unknown').length ?? 0,
      certificateCount: inventory.certificates.length,
      expiredCertificateCount: inventory.certificates.filter((certificate) => certificate.state === 'expired').length,
    } : {}),
  }
  try {
    return await HisStatusObservation.findOneAndUpdate(
      { ownerId, jobId: job.jobId },
      { $setOnInsert: observation },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    ).lean()
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
    return HisStatusObservation.findOne({ ownerId, jobId: job.jobId }).lean()
  }
}

export async function listHisStatusObservations(
  ownerId: string,
  serviceId?: HisStatusServiceId,
  limit = 50,
) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid owner id')
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)))
  return HisStatusObservation.find({ ownerId, ...(serviceId ? { serviceId } : {}) })
    .sort({ observedAt: -1 })
    .limit(safeLimit)
    .select('-ownerId')
    .lean()
}
