import { describe, expect, it } from 'vitest'
import { hisServices } from './catalog.js'
import { discoverEmbeddedHisComponents } from './runtime-discovery.js'
import type { HisProxmoxServerInventory } from './inventory.js'
import type { HisRuntimeRegistryEntry } from './runtime.js'

const server: HisProxmoxServerInventory = {
  id: 'server-a', name: 'PVE A', status: 'online',
  guests: [{ serverId: 'server-a', serverName: 'PVE A', node: 'pve-1', type: 'ct', vmid: 101, status: 'running' }],
}
const parent: HisRuntimeRegistryEntry = {
  schemaVersion: 1, serviceId: 'swag', instanceId: 'swag:main', relation: 'standalone',
  guest: { serverId: 'server-a', type: 'ct', id: 101 }, source: 'his-installer',
  discoveredAt: '2026-12-21T11:00:00.000Z', lastSeenAt: '2026-12-21T11:59:00.000Z',
  observations: {},
}

describe('embedded HIS component discovery', () => {
  it('does not mistake an embedded component for an autonomous guest', () => {
    const result = discoverEmbeddedHisComponents(hisServices, [], [server])
    const crowdsec = result.find((item) => item.serviceId === 'crowdsec')
    expect(crowdsec?.guestType).toBe('ct')
    expect(crowdsec?.state).toBe('host-present-unverified')
    expect(crowdsec?.componentInstanceId).toBeUndefined()
  })

  it('recognizes only an explicit embedded runtime record linked to one parent', () => {
    const component: HisRuntimeRegistryEntry = {
      ...parent, serviceId: 'crowdsec', instanceId: 'crowdsec:swag-main',
      relation: 'embedded', parentInstanceId: 'swag:main',
    }
    const result = discoverEmbeddedHisComponents(hisServices, [parent, component], [server])
    expect(result.find((item) => item.serviceId === 'crowdsec')?.state).toBe('observed')
  })

  it('reports orphaned and ambiguous identities without choosing one', () => {
    const orphan: HisRuntimeRegistryEntry = {
      ...parent, serviceId: 'crowdsec', instanceId: 'crowdsec:orphan',
      relation: 'embedded', parentInstanceId: 'missing:parent',
    }
    expect(discoverEmbeddedHisComponents(hisServices, [orphan], [server]).find((item) => item.serviceId === 'crowdsec')?.state).toBe('orphaned')
    expect(discoverEmbeddedHisComponents(hisServices, [parent, parent], [server]).find((item) => item.serviceId === 'crowdsec')?.state).toBe('ambiguous')
  })

  it('keeps host presence unknown when inventory is partial or offline', () => {
    const partial = { ...server, status: 'partial' as const, guests: [] }
    expect(discoverEmbeddedHisComponents(hisServices, [], [partial]).find((item) => item.serviceId === 'crowdsec')?.state).toBe('unknown')
  })
})
