import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  policyFindOne: vi.fn(),
  observationFindOneAndUpdate: vi.fn(),
  collect: vi.fn(),
  collectOci: vi.fn(),
}))

vi.mock('../../models/HisVersionSourcePolicy.js', () => ({
  HisVersionSourcePolicy: { findOne: mocks.policyFindOne },
}))
vi.mock('../../models/HisVersionObservation.js', () => ({
  HisVersionObservation: { findOneAndUpdate: mocks.observationFindOneAndUpdate },
}))
vi.mock('./version-collector.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./version-collector.js')>()
  return { ...actual, collectGithubReleaseVersion: mocks.collect, collectOciRegistryVersion: mocks.collectOci }
})

import { HisVersionCollectorError } from './version-collector.js'
import { syncHisVersionSource } from './version-source-sync.js'

const ownerId = '507f1f77bcf86cd799439011'
const allowlist = { githubRepositories: ['acme/docker'], registryHosts: [], aptPackages: [], serviceIds: [] }
const policy = { ownerId, serviceId: 'docker', sourceKind: 'github-release', sourceId: 'acme/docker', enabled: true, maxAgeSeconds: 3600 }
const record = { serviceId: 'docker', sourceKind: 'github-release', sourceId: 'acme/docker', status: 'ok', value: '2.0.0', observedAt: new Date('2026-12-22T11:00:00.000Z'), maxAgeSeconds: 3600 }

function preparePolicy(value = policy) {
  mocks.policyFindOne.mockReturnValue({ lean: vi.fn().mockResolvedValue(value) })
}
function prepareObservation(value = record) {
  mocks.observationFindOneAndUpdate.mockReturnValue({
    select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(value) }),
  })
}

describe('HIS version source synchronization', () => {
  beforeEach(() => vi.clearAllMocks())

  it('synchronizes only the enabled exact owner-scoped allowlisted GitHub source', async () => {
    preparePolicy()
    prepareObservation()
    mocks.collect.mockResolvedValue({
      value: '2.0.0', source: 'github-release', observedAt: '2026-12-22T12:00:00.000Z', maxAgeSeconds: 3600,
    })
    const result = await syncHisVersionSource({
      ownerId, serviceId: 'docker', sourceKind: 'github-release', sourceId: 'acme/docker',
      allowlist, now: new Date('2026-12-22T12:00:00.000Z'),
    })
    expect(result.freshness).toBe('fresh')
    expect(mocks.policyFindOne).toHaveBeenCalledWith({ ownerId, serviceId: 'docker', sourceKind: 'github-release', sourceId: 'acme/docker' })
    expect(mocks.collect).toHaveBeenCalledWith(expect.objectContaining({ repository: 'acme/docker', allowedRepositories: ['acme/docker'] }))
    expect(mocks.observationFindOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId, serviceId: 'docker', sourceKind: 'github-release', sourceId: 'acme/docker' }),
      expect.objectContaining({ $set: expect.objectContaining({ status: 'ok', value: '2.0.0' }) }),
      expect.objectContaining({ upsert: true, new: true, runValidators: true }),
    )
  })

  it('does not fetch disabled, unsupported or no-longer-allowlisted sources', async () => {
    preparePolicy({ ...policy, enabled: false })
    await expect(syncHisVersionSource({ ownerId, serviceId: 'docker', sourceKind: 'github-release', sourceId: 'acme/docker', allowlist }))
      .rejects.toMatchObject({ code: 'disabled' })
    expect(mocks.collect).not.toHaveBeenCalled()

    preparePolicy({ ...policy, sourceKind: 'apt-package', sourceId: 'nginx', enabled: true })
    await expect(syncHisVersionSource({ ownerId, serviceId: 'docker', sourceKind: 'apt-package', sourceId: 'nginx', allowlist }))
      .rejects.toMatchObject({ code: 'invalid' })
    expect(mocks.collect).not.toHaveBeenCalled()
  })

  it('synchronizes OCI manifests only through the server allowlisted registry host', async () => {
    preparePolicy({ ...policy, sourceKind: 'oci-registry', sourceId: 'ghcr.io/acme/docker:latest' })
    prepareObservation()
    mocks.collectOci.mockResolvedValue({
      value: '3.2.1', source: 'container-image', observedAt: '2026-12-22T12:00:00.000Z', maxAgeSeconds: 3600,
    })
    const result = await syncHisVersionSource({
      ownerId, serviceId: 'docker', sourceKind: 'oci-registry', sourceId: 'ghcr.io/acme/docker:latest',
      allowlist: { ...allowlist, registryHosts: ['ghcr.io'] },
      now: new Date('2026-12-22T12:00:00.000Z'),
    })
    expect(result.freshness).toBe('fresh')
    expect(mocks.collectOci).toHaveBeenCalledWith(expect.objectContaining({
      sourceId: 'ghcr.io/acme/docker:latest', allowedRegistryHosts: ['ghcr.io'],
    }))
    expect(mocks.collect).not.toHaveBeenCalled()
  })

  it('records source errors without overwriting the last successful version evidence', async () => {
    preparePolicy()
    prepareObservation({ ...record, value: '1.9.9', observedAt: new Date('2026-12-21T12:00:00.000Z') })
    mocks.collect.mockRejectedValue(new HisVersionCollectorError('unavailable', 'source unavailable'))
    const result = await syncHisVersionSource({
      ownerId, serviceId: 'docker', sourceKind: 'github-release', sourceId: 'acme/docker',
      allowlist, now: new Date('2026-12-22T12:00:00.000Z'),
    })
    expect(result.freshness).toBe('source_error')
    const update = mocks.observationFindOneAndUpdate.mock.calls[0]?.[1]
    expect(update.$set).toEqual({ status: 'source_error', errorCode: 'unavailable' })
    expect(update.$setOnInsert).toBeDefined()
    expect(update.$set).not.toHaveProperty('value')
    expect(update.$set).not.toHaveProperty('observedAt')
  })
})
