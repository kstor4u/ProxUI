import { describe, expect, it } from 'vitest'
import { hisServices } from './catalog.js'
import {
  isCompleteProxmoxNodeInventory,
  reconcileHisInventory,
  type HisProxmoxServerInventory,
} from './inventory.js'

const completeServer: HisProxmoxServerInventory = {
  id: 'server-1',
  name: 'PVE principal',
  status: 'online',
  guests: [
    { serverId: 'server-1', serverName: 'PVE principal', node: 'pve-1', type: 'ct', vmid: 101, name: 'swag', status: 'running' },
    { serverId: 'server-1', serverName: 'PVE principal', node: 'pve-1', type: 'vm', vmid: 103, name: 'docker', status: 'running' },
    { serverId: 'server-1', serverName: 'PVE principal', node: 'pve-1', type: 'ct', vmid: 109, name: 'dns', status: 'stopped' },
  ],
}

describe('isCompleteProxmoxNodeInventory', () => {
  it('does not treat an empty node list as a complete inventory', () => {
    expect(isCompleteProxmoxNodeInventory(0, [])).toBe(false)
  })

  it('requires a completion result for every returned node', () => {
    expect(isCompleteProxmoxNodeInventory(2, [true])).toBe(false)
    expect(isCompleteProxmoxNodeInventory(2, [true, false])).toBe(false)
    expect(isCompleteProxmoxNodeInventory(2, [true, true])).toBe(true)
  })

  it('rejects invalid node counts', () => {
    expect(isCompleteProxmoxNodeInventory(-1, [])).toBe(false)
    expect(isCompleteProxmoxNodeInventory(1.5, [true])).toBe(false)
  })
})

describe('reconcileHisInventory', () => {
  it('marks fixed CT and VM resources present only from matching Proxmox guest IDs and types', () => {
    const result = reconcileHisInventory(hisServices, [completeServer])
    expect(result.coverage).toBe('complete')
    expect(result.servers[0]).toMatchObject({ status: 'online', guestCount: 3 })
    expect(result.services.find((item) => item.serviceId === 'swag')).toMatchObject({
      state: 'present', guestId: 101, guestType: 'ct',
    })
    expect(result.services.find((item) => item.serviceId === 'docker')).toMatchObject({
      state: 'present', guestId: 103, guestType: 'vm',
    })
    expect(result.services.find((item) => item.serviceId === 'dns')).toMatchObject({
      state: 'present', guestId: 109, matches: [{ status: 'stopped' }],
    })
  })

  it('marks a guest absent only when every registered server inventory is complete', () => {
    const complete = reconcileHisInventory(hisServices, [completeServer])
    expect(complete.services.find((item) => item.serviceId === 'maps')?.state).toBe('absent')

    const partial = reconcileHisInventory(hisServices, [{
      ...completeServer,
      status: 'partial',
      error: 'Certaines listes de machines sont indisponibles.',
    }])
    expect(partial.coverage).toBe('partial')
    expect(partial.services.find((item) => item.serviceId === 'maps')?.state).toBe('unknown')
  })

  it('exposes per-server node coverage and observation timestamp', () => {
    const result = reconcileHisInventory(hisServices, [{ ...completeServer, expectedNodes: 3, queriedNodes: 2, observedAt: '2026-12-21T12:00:00.000Z', status: 'partial' }])
    expect(result.servers[0]).toMatchObject({ expectedNodes: 3, queriedNodes: 2, observedAt: '2026-12-21T12:00:00.000Z' })
  })

  it('does not infer absence when no Proxmox server is configured or reachable', () => {
    const result = reconcileHisInventory(hisServices, [])
    expect(result.coverage).toBe('unavailable')
    expect(result.services.find((item) => item.serviceId === 'swag')?.state).toBe('unknown')
  })

  it('reports the host guest for embedded services without claiming the component is installed', () => {
    const result = reconcileHisInventory(hisServices, [completeServer])
    expect(result.services.find((item) => item.serviceId === 'crowdsec')).toMatchObject({
      state: 'host-present',
      guestId: 101,
      guestType: 'ct',
    })
    expect(result.services.find((item) => item.serviceId === 'crowdsec')?.explanation).toContain('composant intégré reste à vérifier')
  })

  it('keeps dynamic services untracked without a HIS runtime registry', () => {
    const result = reconcileHisInventory(hisServices, [completeServer])
    expect(result.services.find((item) => item.serviceId === 'webapps')).toMatchObject({
      state: 'untracked',
      matches: [],
    })
  })

  it('reports duplicate guest IDs across servers instead of choosing one', () => {
    const duplicate: HisProxmoxServerInventory = {
      ...completeServer,
      id: 'server-2',
      name: 'PVE secondaire',
      guests: [{
        serverId: 'server-2', serverName: 'PVE secondaire', node: 'pve-2', type: 'ct', vmid: 101, name: 'swag-copy', status: 'stopped',
      }],
    }
    const result = reconcileHisInventory(hisServices, [completeServer, duplicate])
    expect(result.services.find((item) => item.serviceId === 'swag')).toMatchObject({
      state: 'multiple',
      matches: expect.arrayContaining([
        expect.objectContaining({ serverId: 'server-1' }),
        expect.objectContaining({ serverId: 'server-2' }),
      ]),
    })
  })
})
