import { beforeEach, describe, expect, it, vi } from 'vitest'

const { create, findOne, find, updateOne, appendEvent } = vi.hoisted(() => ({
  create: vi.fn(), findOne: vi.fn(), find: vi.fn(), updateOne: vi.fn(), appendEvent: vi.fn(),
}))
vi.mock('../models/ApplicationDeploymentPlan.js', () => ({
  ApplicationDeploymentPlan: { create, findOne, find, updateOne },
}))
vi.mock('./application-deployment-plan-events.js', () => ({ appendApplicationDeploymentPlanEvent: appendEvent }))

import {
  persistApplicationDeploymentPreview,
  revalidateApplicationDeploymentPlan,
} from './application-deployment-plans.js'

const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const planId = '507f1f77bcf86cd799439013'
const key = '00000000-0000-4000-8000-000000000001'
const now = new Date('2026-12-22T12:00:00.000Z')
const freshness = () => ({
  generatedAt: now.toISOString(), expiresAt: '2026-12-22T12:05:00.000Z',
  templateDigest: 'a'.repeat(64), catalogDigest: 'b'.repeat(64), inventoryDigest: 'c'.repeat(64),
  target: { serverId: 'server-1', node: 'pve-1', guestType: 'lxc' as const, guestId: 204 },
  policyDigest: 'd'.repeat(64), parameterDigest: '1'.repeat(64),
})
const preview = () => ({
  schemaVersion: 1 as const,
  template: { templateId: 'paperless-default', appId: 'paperless', version: '2.14.7', digest: 'a'.repeat(64) },
  target: { serverId: 'server-1', node: 'pve-1', guestType: 'lxc' as const, guestId: 204 },
  desired: {
    guestType: 'lxc', architecture: 'amd64',
    resourceProfile: 'minimal', allocatedResources: { vcpu: 1, memoryMiB: 512, diskGiB: 8 },
    resources: { minimum: { vcpu: 1, memoryMiB: 512, diskGiB: 8 }, recommended: { vcpu: 2, memoryMiB: 1024, diskGiB: 16 } },
    disk: { storageClass: 'local-lvm', sizeGiB: 8 }, network: { bridge: 'vmbr0', firewall: true },
    ports: [], volumes: [], backupPolicy: { required: false },
  },
  observed: { proxmoxVersion: '8.3', architecture: 'amd64', availableVcpu: 8, availableMemoryMiB: 8192, storageClasses: [], bridges: [{ name: 'vmbr0' }], guestIdAvailable: true, backupPolicyStatus: 'not_required' },
  inventoryDigest: 'c'.repeat(64), catalogDigest: 'b'.repeat(64), policyDigest: 'd'.repeat(64), parameterDigest: '1'.repeat(64), integrationEvidenceDigest: '2'.repeat(64), integrationEvidence: { dns: null, tls: { state: 'passed' as const, observedAt: now.toISOString(), digest: null, records: [] } },
  planDigest: 'e'.repeat(64), generatedAt: now.toISOString(), expiresAt: '2026-12-22T12:05:00.000Z',
  checks: [{ code: 'cpu', state: 'passed' as const, summary: 'CPU available' }],
  blockers: [], unknowns: [], readyForReview: true,
  dependencyOrder: ['postgresql@16.2.0', 'paperless@2.14.7'],
  effects: ['Create one guest'], risks: ['Capacity may change'], rollback: ['No change was applied'],
  executionAvailable: false as const,
})
function query(value: unknown) {
  return { select: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(value) }
}

describe('application deployment plans', () => {
  beforeEach(() => vi.clearAllMocks())

  it('persists an owner-bound, non-executable preview with a bounded expiry', async () => {
    findOne.mockReturnValue(query(null))
    create.mockImplementation(async (value) => value)
    const result = await persistApplicationDeploymentPreview(ownerId, actorId, key, preview(), freshness(), now)
    expect(result.reused).toBe(false)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, createdBy: actorId, idempotencyKey: key, status: 'preview', preview: expect.objectContaining({ executionAvailable: false }),
    }))
  })

  it('reuses the same idempotency key only for the same plan digest', async () => {
    findOne.mockReturnValue(query({ planDigest: 'e'.repeat(64), id: planId }))
    await expect(persistApplicationDeploymentPreview(ownerId, actorId, key, preview(), freshness(), now))
      .resolves.toMatchObject({ reused: true })
    const changed = preview()
    changed.planDigest = 'f'.repeat(64)
    await expect(persistApplicationDeploymentPreview(ownerId, actorId, key, changed, freshness(), now))
      .rejects.toThrow('Deployment plan idempotency conflict')
  })

  it('rejects mismatched target bindings and executable previews', async () => {
    const changed = freshness()
    changed.target.guestId = 205
    await expect(persistApplicationDeploymentPreview(ownerId, actorId, key, preview(), changed, now))
      .rejects.toThrow('Deployment preview target or digest does not match freshness binding')
    await expect(persistApplicationDeploymentPreview(ownerId, actorId, key, { ...preview(), executionAvailable: true }, freshness(), now))
      .rejects.toThrow()
  })

  it('rejects catalog or policy digest drift before persistence', async () => {
    const changedCatalog = preview()
    changedCatalog.catalogDigest = 'f'.repeat(64)
    await expect(persistApplicationDeploymentPreview(ownerId, actorId, key, changedCatalog, freshness(), now))
      .rejects.toThrow('Deployment preview target or digest does not match freshness binding')
    const changedPolicy = preview()
    changedPolicy.policyDigest = '1'.repeat(64)
    await expect(persistApplicationDeploymentPreview(ownerId, actorId, key, changedPolicy, freshness(), now))
      .rejects.toThrow('Deployment preview target or digest does not match freshness binding')
  })

  it('rejects unknown preview fields so secret material cannot enter persisted snapshots', async () => {
    await expect(persistApplicationDeploymentPreview(
      ownerId, actorId, key, { ...preview(), password: 'plaintext-secret' }, freshness(), now,
    )).rejects.toThrow()
  })

  it('keeps blocked previews out of the reviewable state', async () => {
    findOne.mockReturnValue(query(null))
    create.mockImplementation(async (value) => value)
    const blocked = preview()
    blocked.readyForReview = false
    const result = await persistApplicationDeploymentPreview(ownerId, actorId, key, blocked, freshness(), now)
    expect(result.plan.status).toBe('blocked')
  })

  it('expires stale previews with owner-scoped compare-and-set and an event', async () => {
    const now = new Date('2026-12-22T12:00:00.000Z')
    find.mockReturnValue(query([{ _id: planId, planDigest: 'e'.repeat(64) }]))
    updateOne.mockResolvedValue({ modifiedCount: 1 })
    await expect((await import('./application-deployment-plans.js')).expireApplicationDeploymentPlans(ownerId, now))
      .resolves.toBe(1)
    expect(updateOne).toHaveBeenCalledWith(
      { _id: planId, ownerId, status: { $in: ['preview', 'blocked', 'approved'] }, expiresAt: { $lte: now } },
      { $set: { status: 'expired', staleReasons: ['expired'] } },
    )
    expect(appendEvent).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, planId, type: 'preview.expired', planDigest: 'e'.repeat(64), occurredAt: now,
    }))
  })

  it('lists plans only for the owner and omits internal freshness bindings', async () => {
    const rows = [{ planDigest: 'e'.repeat(64), status: 'preview' }]
    find.mockReturnValueOnce(query([])).mockReturnValueOnce(query(rows))
    await expect((await import('./application-deployment-plans.js')).listApplicationDeploymentPlans(ownerId, 10))
      .resolves.toEqual(rows)
    expect(find).toHaveBeenNthCalledWith(1, { ownerId, status: { $in: ['preview', 'blocked', 'approved'] }, expiresAt: { $lte: expect.any(Date) } })
    expect(find).toHaveBeenNthCalledWith(2, { ownerId })
    expect(find.mock.results[1].value.select).toHaveBeenCalledWith('-freshness -ownerId -createdBy -idempotencyKey -approvedBy -revokedBy')
  })

  it('reads one plan through an owner-scoped query and hides internal bindings', async () => {
    find.mockReturnValueOnce(query([]))
    findOne.mockReturnValue(query({ planDigest: 'e'.repeat(64) }))
    await expect((await import('./application-deployment-plans.js')).getApplicationDeploymentPlan(ownerId, planId))
      .resolves.toEqual({ planDigest: 'e'.repeat(64) })
    expect(findOne).toHaveBeenCalledWith({ _id: planId, ownerId })
    expect(findOne.mock.results[0].value.select).toHaveBeenCalledWith('-ownerId -createdBy -freshness -idempotencyKey -approvedBy -revokedBy')
  })

  it('marks a plan invalidated when its inventory digest changes', async () => {
    const stored = { status: 'preview', freshness: freshness(), staleReasons: [] }
    findOne.mockReturnValue(query(stored))
    updateOne.mockResolvedValue({ modifiedCount: 1 })
    const current = freshness()
    current.inventoryDigest = 'f'.repeat(64)
    const result = await revalidateApplicationDeploymentPlan(ownerId, planId, current, now)
    expect(result).toMatchObject({ status: 'invalidated', canApprove: false, staleReasons: ['inventory_changed'] })
    expect(updateOne).toHaveBeenCalledWith(
      { _id: planId, ownerId, status: 'preview' },
      { $set: { status: 'invalidated', staleReasons: ['inventory_changed'] } },
    )
  })
})
