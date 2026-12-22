import { createHash } from 'node:crypto'
import { Types } from 'mongoose'
import { HisVersionObservation } from '../../models/HisVersionObservation.js'
import { HisVersionSourcePolicy } from '../../models/HisVersionSourcePolicy.js'
import { buildHisVersionSourcePolicy, type HisVersionSourceAllowlist, type HisVersionSourceKind } from './version-sources.js'
import { collectGithubReleaseVersion, collectOciRegistryVersion, HisVersionCollectorError } from './version-collector.js'

export class HisVersionSourceSyncError extends Error {
  constructor(public readonly code: 'not_found' | 'disabled' | 'not_supported' | 'invalid', message: string) {
    super(message)
    this.name = 'HisVersionSourceSyncError'
  }
}

export async function saveHisVersionSourcePolicy(input: {
  ownerId: string
  actorId: string
  serviceId: string
  sourceKind: HisVersionSourceKind
  sourceId: string
  enabled?: boolean
  maxAgeSeconds?: number
}, allowlist: HisVersionSourceAllowlist) {
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)) throw new HisVersionSourceSyncError('invalid', 'Invalid version source owner.')
  let policy: ReturnType<typeof buildHisVersionSourcePolicy>
  try { policy = buildHisVersionSourcePolicy(input, allowlist) }
  catch { throw new HisVersionSourceSyncError('invalid', 'Version source is not present in the server allowlist or has an invalid policy.') }
  if (policy.enabled && !['github-release', 'oci-registry'].includes(policy.sourceKind)) throw new HisVersionSourceSyncError('not_supported', 'This source provider has no bounded synchronizer yet.')
  return HisVersionSourcePolicy.findOneAndUpdate({
    ownerId: input.ownerId,
    serviceId: policy.serviceId,
    sourceKind: policy.sourceKind,
    sourceId: policy.sourceId,
  }, {
    $set: { enabled: policy.enabled, maxAgeSeconds: policy.maxAgeSeconds, actorId: input.actorId },
    $setOnInsert: { ownerId: input.ownerId, serviceId: policy.serviceId, sourceKind: policy.sourceKind, sourceId: policy.sourceId },
  }, { upsert: true, new: true, runValidators: true }).select('-ownerId -actorId').lean()
}

export async function listHisVersionSourcePolicies(ownerId: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new HisVersionSourceSyncError('invalid', 'Invalid version source owner.')
  return HisVersionSourcePolicy.find({ ownerId }).select('-ownerId -actorId').sort({ serviceId: 1, sourceKind: 1, sourceId: 1 }).lean()
}

export function classifyHisVersionObservationFreshness(observedAt: Date | string, maxAgeSeconds: number, now = new Date()): 'fresh' | 'stale' {
  const ageMs = now.getTime() - new Date(observedAt).getTime()
  return Number.isFinite(ageMs) && ageMs >= 0 && Number.isInteger(maxAgeSeconds)
    && maxAgeSeconds >= 300 && maxAgeSeconds <= 2592000 && ageMs <= maxAgeSeconds * 1000 ? 'fresh' : 'stale'
}

export async function listHisVersionObservations(ownerId: string, now = new Date()) {
  if (!Types.ObjectId.isValid(ownerId)) throw new HisVersionSourceSyncError('invalid', 'Invalid version source owner.')
  const records = await HisVersionObservation.find({ ownerId }).select('-ownerId').sort({ serviceId: 1, sourceKind: 1, sourceId: 1 }).lean()
  return records.map((record) => {
    return { ...record, freshness: classifyHisVersionObservationFreshness(record.observedAt, record.maxAgeSeconds, now) }
  })
}

/** Synchronize only an enabled, exact allowlisted GitHub release source; failures never erase last-known evidence. */
export async function syncHisVersionSource(input: {
  ownerId: string
  serviceId: string
  sourceKind: HisVersionSourceKind
  sourceId: string
  allowlist: HisVersionSourceAllowlist
  now?: Date
  fetcher?: typeof fetch
}) {
  if (!Types.ObjectId.isValid(input.ownerId)) throw new HisVersionSourceSyncError('invalid', 'Invalid version source owner.')
  const policy = await HisVersionSourcePolicy.findOne({
    ownerId: input.ownerId,
    serviceId: input.serviceId,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
  }).lean()
  if (!policy) throw new HisVersionSourceSyncError('not_found', 'Version source policy not found.')
  if (!policy.enabled) throw new HisVersionSourceSyncError('disabled', 'Version source synchronization is disabled.')
  try { buildHisVersionSourcePolicy(policy, input.allowlist) }
  catch { throw new HisVersionSourceSyncError('invalid', 'Version source policy is no longer present in the server allowlist.') }
  if (policy.sourceKind !== 'github-release' && policy.sourceKind !== 'oci-registry') throw new HisVersionSourceSyncError('not_supported', 'This source provider has no synchronizer yet.')

  try {
    const evidence = policy.sourceKind === 'github-release'
      ? await collectGithubReleaseVersion({
        repository: policy.sourceId,
        allowedRepositories: input.allowlist.githubRepositories,
        maxAgeSeconds: policy.maxAgeSeconds,
        now: input.now,
        fetcher: input.fetcher,
      })
      : await collectOciRegistryVersion({
        sourceId: policy.sourceId,
        allowedRegistryHosts: input.allowlist.registryHosts,
        maxAgeSeconds: policy.maxAgeSeconds,
        now: input.now,
        fetcher: input.fetcher,
      })
    const evidenceDigest = createHash('sha256').update(JSON.stringify(evidence), 'utf8').digest('hex')
    const record = await HisVersionObservation.findOneAndUpdate({
      ownerId: input.ownerId, serviceId: policy.serviceId, sourceKind: policy.sourceKind, sourceId: policy.sourceId,
    }, {
      $set: {
        status: 'ok', value: evidence.value, observedAt: new Date(evidence.observedAt),
        maxAgeSeconds: evidence.maxAgeSeconds, evidenceDigest, errorCode: null,
      },
      $setOnInsert: {
        ownerId: input.ownerId, serviceId: policy.serviceId, sourceKind: policy.sourceKind, sourceId: policy.sourceId,
      },
    }, { upsert: true, new: true, runValidators: true }).select('-ownerId').lean()
    return { record, freshness: 'fresh' as const }
  } catch (error) {
    if (!(error instanceof HisVersionCollectorError)) throw error
    const record = await HisVersionObservation.findOneAndUpdate({
      ownerId: input.ownerId, serviceId: policy.serviceId, sourceKind: policy.sourceKind, sourceId: policy.sourceId,
    }, {
      $set: { status: 'source_error', errorCode: error.code },
      $setOnInsert: {
        ownerId: input.ownerId, serviceId: policy.serviceId, sourceKind: policy.sourceKind, sourceId: policy.sourceId,
        observedAt: input.now ?? new Date(), maxAgeSeconds: policy.maxAgeSeconds, value: null, evidenceDigest: null,
      },
    }, { upsert: true, new: true, runValidators: true }).select('-ownerId').lean()
    return { record, freshness: 'source_error' as const }
  }
}
