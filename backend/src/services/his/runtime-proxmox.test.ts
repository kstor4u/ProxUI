import { describe, expect, it } from 'vitest'
import type { HisRuntimeRegistryEntry } from './runtime.js'
import type { HisProxmoxServerInventory } from './inventory.js'
import { applyProxmoxGuestObservation, applyProxmoxGuestObservations, findExactProxmoxGuestNode } from './runtime-proxmox.js'

const entry: HisRuntimeRegistryEntry = {
  schemaVersion: 1,
  serviceId: 'webapps',
  instanceId: 'webapp:notes:01',
  relation: 'standalone',
  guest: { serverId: 'server-a', type: 'ct', id: 205 },
  source: 'his-installer',
  discoveredAt: '2026-12-21T11:00:00.000Z',
  lastSeenAt: '2026-12-21T11:59:00.000Z',
  observations: {
    service: { state: 'healthy', observedAt: '2026-12-21T11:58:00.000Z', maxAgeSeconds: 300 },
    version: { value: '1.4.2', observedAt: '2026-12-21T11:55:00.000Z', maxAgeSeconds: 3600 },
  },
}

const server = (overrides: Partial<HisProxmoxServerInventory> = {}): HisProxmoxServerInventory => ({
  id: 'server-a',
  name: 'PVE A',
  status: 'online',
  guests: [{ serverId: 'server-a', serverName: 'PVE A', node: 'pve-1', type: 'ct', vmid: 205, status: 'running' }],
  ...overrides,
})

describe('Proxmox runtime guest observations', () => {
  it('resolves the node only for one exact server/type/ID match', () => {
    expect(findExactProxmoxGuestNode(entry, [server()])).toBe('pve-1')
    expect(findExactProxmoxGuestNode(entry, [server({ guests: [] })])).toBeUndefined()
    expect(findExactProxmoxGuestNode(entry, [server({ guests: [server().guests[0], server().guests[0]] })])).toBeUndefined()
    expect(findExactProxmoxGuestNode(entry, [server(), server()])).toBeUndefined()
    expect(findExactProxmoxGuestNode(entry, [])).toBeUndefined()
  })

  it('updates only the guest dimension on an exact server/type/ID match', () => {
    const result = applyProxmoxGuestObservation(entry, [server()], '2026-12-21T12:00:00.000Z')
    expect(result.observations.guest).toEqual({
      state: 'running', observedAt: '2026-12-21T12:00:00.000Z', maxAgeSeconds: 120,
    })
    expect(result.observations.service).toEqual(entry.observations.service)
    expect(result.observations.version).toEqual(entry.observations.version)
  })

  it('maps an explicitly stopped guest without changing service health', () => {
    const result = applyProxmoxGuestObservation(entry, [server({
      guests: [{ serverId: 'server-a', serverName: 'PVE A', node: 'pve-1', type: 'ct', vmid: 205, status: 'stopped' }],
    })])
    expect(result.observations.guest?.state).toBe('stopped')
    expect(result.observations.service?.state).toBe('healthy')
  })

  it('does not match the same VMID on another Proxmox server', () => {
    const other = server({
      id: 'server-b',
      guests: [{ serverId: 'server-b', serverName: 'PVE B', node: 'pve-2', type: 'ct', vmid: 205, status: 'running' }],
    })
    expect(applyProxmoxGuestObservation(entry, [other])).toBe(entry)
  })

  it('requires exact guest type and ID', () => {
    const wrongType = server({ guests: [{ serverId: 'server-a', serverName: 'PVE A', node: 'pve-1', type: 'vm', vmid: 205, status: 'running' }] })
    const wrongId = server({ guests: [{ serverId: 'server-a', serverName: 'PVE A', node: 'pve-1', type: 'ct', vmid: 206, status: 'running' }] })
    expect(applyProxmoxGuestObservation(entry, [wrongType])).toBe(entry)
    expect(applyProxmoxGuestObservation(entry, [wrongId])).toBe(entry)
  })

  it('does not infer stopped or absent from partial/offline/empty inventories', () => {
    expect(applyProxmoxGuestObservation(entry, [server({ status: 'partial', guests: [] })])).toBe(entry)
    expect(applyProxmoxGuestObservation(entry, [server({ status: 'offline', guests: [] })])).toBe(entry)
    expect(applyProxmoxGuestObservation(entry, [])).toBe(entry)
  })

  it('does not choose between duplicate matching guests or duplicate server identities', () => {
    const duplicateGuest = server({ guests: [server().guests[0], server().guests[0]] })
    expect(applyProxmoxGuestObservation(entry, [duplicateGuest])).toBe(entry)
    expect(applyProxmoxGuestObservation(entry, [server(), server()])).toBe(entry)
  })

  it('maps unrecognized Proxmox states to unknown', () => {
    const result = applyProxmoxGuestObservation(entry, [server({
      guests: [{ serverId: 'server-a', serverName: 'PVE A', node: 'pve-1', type: 'ct', vmid: 205, status: 'paused' }],
    })])
    expect(result.observations.guest?.state).toBe('unknown')
  })

  it('applies evidence to all entries without mutating input records', () => {
    const result = applyProxmoxGuestObservations([entry], [server()])
    expect(result[0]).not.toBe(entry)
    expect(entry.observations.guest).toBeUndefined()
    expect(result[0].observations.guest?.state).toBe('running')
  })
})
