import { beforeEach, describe, expect, it, vi } from 'vitest'

const { find, findOne, findOneAndUpdate } = vi.hoisted(() => ({ find: vi.fn(), findOne: vi.fn(), findOneAndUpdate: vi.fn() }))
vi.mock('../../models/HisStatusObservation.js', () => ({
  HisStatusObservation: { find, findOne, findOneAndUpdate },
}))

import { listHisStatusObservations, recordHisStatusObservation } from './status-history.js'
import type { HisAgentJob } from './client.js'

const ownerId = '507f1f77bcf86cd799439011'
const job: HisAgentJob = {
  jobId: '4c7f7b10-8f31-4c0d-b5de-6f7a5b1d1b11',
  requestId: 'a1b2c3d4-e5f6-4789-8abc-123456789012',
  serviceId: 'swag',
  operation: 'status' as const,
  status: 'succeeded' as const,
  createdAt: '2026-12-22T00:00:00.000Z',
  updatedAt: '2026-12-22T00:00:02.000Z',
  result: {
    schemaVersion: 1 as const,
    requestId: 'a1b2c3d4-e5f6-4789-8abc-123456789012',
    result: {
      schemaVersion: 1 as const,
      serviceId: 'swag' as const,
      operation: 'status' as const,
      guestId: 101,
      state: 'running' as const,
      components: [{ name: 'nginx', state: 'running' as const }],
      observedAt: '2026-12-22T00:00:00.000Z',
      routeInventory: {
        status: 'partial' as const,
        domains: ['app.example.com'],
        routes: [
          { domain: 'app.example.com', serviceId: 'docker' as const, certificateCoverage: 'not_covered' as const, dnsStatus: 'unresolved' as const },
          { domain: 'other.example.com', serviceId: null, certificateCoverage: 'unknown' as const, dnsStatus: 'unknown' as const },
        ],
        certificates: [
          { name: 'example.com', expiresAt: null, state: 'expired' as const },
        ],
      },
    },
  },
}

describe('HIS status observation history', () => {
  beforeEach(() => vi.clearAllMocks())

  it('does not persist queued or failed jobs', async () => {
    await expect(recordHisStatusObservation(ownerId, { ...job, status: 'queued', result: undefined })).resolves.toBeNull()
    await expect(recordHisStatusObservation(ownerId, { ...job, status: 'failed', result: undefined })).resolves.toBeNull()
    expect(findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('stores bounded summaries without raw route or certificate names', async () => {
    const row = { jobId: job.jobId, serviceId: 'swag' }
    const lean = vi.fn().mockResolvedValue(row)
    findOneAndUpdate.mockReturnValue({ lean })
    await expect(recordHisStatusObservation(ownerId, job)).resolves.toBe(row)
    const update = findOneAndUpdate.mock.calls[0][1]
    expect(update.$setOnInsert).toMatchObject({
      ownerId,
      jobId: job.jobId,
      serviceId: 'swag',
      guestId: 101,
      state: 'running',
      routeInventoryStatus: 'partial',
      routeSnapshotDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      routeCount: 2,
      uncoveredRouteCount: 1,
      unknownRouteCount: 1,
      unresolvedDnsRouteCount: 1,
      unknownDnsRouteCount: 1,
      certificateCount: 1,
      expiredCertificateCount: 1,
    })
    expect(update.$setOnInsert).not.toHaveProperty('domains')
    expect(update.$setOnInsert).not.toHaveProperty('routes')
    expect(update.$setOnInsert).not.toHaveProperty('certificates')
  })

  it('changes the snapshot digest when observable DNS, TLS or route metadata changes', async () => {
    findOneAndUpdate.mockReturnValue({ lean: vi.fn().mockResolvedValue(null) })
    await recordHisStatusObservation(ownerId, job)
    const first = findOneAndUpdate.mock.calls[0][1].$setOnInsert.routeSnapshotDigest
    const changedJob = {
      ...job,
      jobId: '5d8e8f20-9f42-4c3b-a1f0-7b6d5e4c3a21',
      result: {
        ...job.result!,
        result: {
          ...job.result!.result,
          routeInventory: {
            ...job.result!.result.routeInventory!,
            routes: job.result!.result.routeInventory!.routes!.map((route) => ({
              ...route, dnsStatus: route.domain === 'app.example.com' ? 'resolved' as const : route.dnsStatus,
            })),
          },
        },
      },
    } as HisAgentJob
    await recordHisStatusObservation(ownerId, changedJob)
    const second = findOneAndUpdate.mock.calls[1][1].$setOnInsert.routeSnapshotDigest
    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(second).toMatch(/^[a-f0-9]{64}$/)
    expect(second).not.toBe(first)
  })

  it('recovers from concurrent duplicate status observation inserts', async () => {
    const row = { jobId: job.jobId }
    findOneAndUpdate.mockReturnValueOnce({ lean: () => Promise.reject({ code: 11000 }) })
    findOne.mockReturnValueOnce({ lean: () => Promise.resolve(row) })
    await expect(recordHisStatusObservation(ownerId, job)).resolves.toBe(row)
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1)
    expect(findOne).toHaveBeenCalledWith({ ownerId, jobId: job.jobId })
  })

  it('lists only the owner and selected service with a bounded limit', async () => {
    const rows = [{ jobId: job.jobId }]
    const lean = vi.fn().mockResolvedValue(rows)
    const select = vi.fn().mockReturnValue({ lean })
    const limit = vi.fn().mockReturnValue({ select })
    const sort = vi.fn().mockReturnValue({ limit })
    find.mockReturnValue({ sort })
    await expect(listHisStatusObservations(ownerId, 'swag', 500)).resolves.toBe(rows)
    expect(find).toHaveBeenCalledWith({ ownerId, serviceId: 'swag' })
    expect(sort).toHaveBeenCalledWith({ observedAt: -1 })
    expect(limit).toHaveBeenCalledWith(100)
    expect(select).toHaveBeenCalledWith('-ownerId')
  })

  it('rejects invalid owners before database access', async () => {
    await expect(listHisStatusObservations('invalid')).rejects.toThrow('Invalid owner id')
    expect(find).not.toHaveBeenCalled()
  })
})
