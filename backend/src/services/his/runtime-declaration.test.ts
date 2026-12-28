import { beforeEach, describe, expect, it, vi } from 'vitest'

const { list, persist, inventories, deleteOne } = vi.hoisted(() => ({
  list: vi.fn(), persist: vi.fn(), inventories: vi.fn(), deleteOne: vi.fn(),
}))
vi.mock('./runtime-registry.js', () => ({ listHisRuntimeEntries: list, persistHisRuntimeEntry: persist }))
vi.mock('./proxmox-inventory.js', () => ({ fetchHisProxmoxServerInventories: inventories }))
vi.mock('../../models/HisRuntimeRecord.js', () => ({ HisRuntimeRecord: { deleteOne } }))

import { declareHisRuntimeInstance, removeHisRuntimeDeclaration } from './runtime-declaration.js'
import { hisRuntimeRegistryEntrySchema, resolveHisRuntimeState } from './runtime.js'

const ownerId = '507f1f77bcf86cd799439011'
const serverId = '507f1f77bcf86cd799439012'
const input = { serviceId: 'docker', instanceId: 'docker-main', serverId, guestType: 'vm' as const, guestId: 103, version: '28.1.0' }
const now = new Date('2026-12-27T10:00:00.000Z')

describe('operator-declared runtime instances', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    list.mockResolvedValue([])
    persist.mockImplementation((_owner: string, _server: string, entry: unknown) => Promise.resolve(entry))
    inventories.mockResolvedValue([{ id: serverId, guests: [{ serverId, type: 'vm', vmid: 103, node: 'pve', status: 'running' }] }])
  })

  it('records a labelled, expiring declaration without any health claim', async () => {
    const entry = await declareHisRuntimeInstance(ownerId, input, now)
    expect(hisRuntimeRegistryEntrySchema.safeParse(entry).success).toBe(true)
    expect(entry.source).toBe('operator-declared')
    expect(entry.observations.version).toMatchObject({ source: 'operator-declared', value: '28.1.0' })
    expect(resolveHisRuntimeState(entry, now.getTime()).service.state).toBe('unknown')
    expect(resolveHisRuntimeState(entry, now.getTime() + 8 * 86_400_000).version.freshness).toBe('stale')
  })

  it('refuses an unknown guest, a wrong guest type and an embedded service', async () => {
    await expect(declareHisRuntimeInstance(ownerId, { ...input, guestId: 999 }, now)).rejects.toMatchObject({ code: 'not_found' })
    await expect(declareHisRuntimeInstance(ownerId, { ...input, guestType: 'ct' }, now)).rejects.toMatchObject({ code: 'invalid' })
    await expect(declareHisRuntimeInstance(ownerId, { ...input, serviceId: 'arr' }, now)).rejects.toMatchObject({ code: 'invalid' })
    expect(persist).not.toHaveBeenCalled()
  })

  it('never replaces automatic evidence nor reuses a name across servers', async () => {
    list.mockResolvedValue([{ instanceId: 'docker-main', source: 'his-agent', guest: { serverId } }])
    await expect(declareHisRuntimeInstance(ownerId, input, now)).rejects.toMatchObject({ code: 'conflict' })
    list.mockResolvedValue([{ instanceId: 'docker-main', source: 'operator-declared', guest: { serverId: '507f1f77bcf86cd799439099' } }])
    await expect(declareHisRuntimeInstance(ownerId, input, now)).rejects.toMatchObject({ code: 'conflict' })
    expect(persist).not.toHaveBeenCalled()
  })

  it('withdraws only declarations', async () => {
    deleteOne.mockResolvedValue({ deletedCount: 0 })
    await expect(removeHisRuntimeDeclaration(ownerId, serverId, 'docker-main')).rejects.toMatchObject({ code: 'not_found' })
    expect(deleteOne).toHaveBeenCalledWith({ ownerId, serverId, instanceId: 'docker-main', 'entry.source': 'operator-declared' })
  })
})
