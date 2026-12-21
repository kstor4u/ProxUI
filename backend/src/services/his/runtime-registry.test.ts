import { describe, expect, it, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  exists: vi.fn(),
  findOneAndUpdate: vi.fn(),
  find: vi.fn(),
}))

vi.mock('../../models/ServerConnection.js', () => ({ ServerConnection: { exists: mocks.exists } }))
vi.mock('../../models/HisRuntimeRecord.js', () => ({ HisRuntimeRecord: { findOneAndUpdate: mocks.findOneAndUpdate, find: mocks.find } }))

import { HisRuntimeRegistryError, listHisRuntimeEntries, persistHisRuntimeEntry } from './runtime-registry.js'

const ownerId = '507f1f77bcf86cd799439011'
const serverId = '507f1f77bcf86cd799439012'
const entry = {
  schemaVersion: 1 as const,
  serviceId: 'webapps',
  instanceId: 'webapp:notes:01',
  relation: 'standalone' as const,
  guest: { serverId, type: 'ct' as const, id: 205 },
  source: 'his-installer' as const,
  discoveredAt: '2026-12-21T11:00:00.000Z',
  lastSeenAt: '2026-12-21T11:59:00.000Z',
  observations: {},
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.exists.mockResolvedValue({ _id: serverId })
  mocks.findOneAndUpdate.mockResolvedValue({})
})

describe('HIS runtime persistence boundary', () => {
  it('validates input and upserts only under an owned server and exact instance identity', async () => {
    await expect(persistHisRuntimeEntry(ownerId, serverId, entry)).resolves.toEqual(entry)
    expect(mocks.exists).toHaveBeenCalledWith({ _id: serverId, ownerId })
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { ownerId, serverId, instanceId: entry.instanceId },
      { $set: { entry }, $setOnInsert: { ownerId, serverId, instanceId: entry.instanceId } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    )
  })

  it('rejects invalid entries before touching persistence', async () => {
    await expect(persistHisRuntimeEntry(ownerId, serverId, { ...entry, shell: 'id' }))
      .rejects.toMatchObject({ code: 'invalid_entry' } satisfies Partial<HisRuntimeRegistryError>)
    expect(mocks.exists).not.toHaveBeenCalled()
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('rejects a guest identity bound to a different server', async () => {
    await expect(persistHisRuntimeEntry(ownerId, serverId, { ...entry, guest: { ...entry.guest, serverId: ownerId } }))
      .rejects.toMatchObject({ code: 'identity_mismatch' })
    expect(mocks.exists).not.toHaveBeenCalled()
  })

  it('rejects servers not owned by the caller', async () => {
    mocks.exists.mockResolvedValue(null)
    await expect(persistHisRuntimeEntry(ownerId, serverId, entry))
      .rejects.toMatchObject({ code: 'server_not_owned' })
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('lists only valid entries scoped to the owner', async () => {
    const lean = vi.fn().mockResolvedValue([{ entry }, { entry: { ...entry, shell: 'id' } }])
    const sort = vi.fn().mockReturnValue({ lean })
    mocks.find.mockReturnValue({ sort })
    await expect(listHisRuntimeEntries(ownerId)).resolves.toEqual([entry])
    expect(mocks.find).toHaveBeenCalledWith({ ownerId })
    expect(sort).toHaveBeenCalledWith({ serverId: 1, instanceId: 1 })
  })
})
