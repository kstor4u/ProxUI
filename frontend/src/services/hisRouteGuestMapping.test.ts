import { describe, expect, it } from 'vitest'
import { buildHisRouteGuestMapping } from './hisRouteGuestMapping'

const guest = { serverId: 'srv-1', serverName: 'PVE principal', node: 'pve1', type: 'ct' as const, vmid: 101 }

describe('SWAG route guest mapping', () => {
  it('maps a known route owner only to one guest in a complete inventory', () => {
    expect(buildHisRouteGuestMapping({
      serviceId: 'swag', inventoryCoverage: 'complete',
      service: { state: 'present', matches: [guest] },
    })).toEqual({ status: 'matched', guests: [guest] })
  })

  it('keeps partial or unavailable inventory unknown even when one match is visible', () => {
    for (const inventoryCoverage of ['partial', 'unavailable'] as const) {
      expect(buildHisRouteGuestMapping({
        serviceId: 'docker', inventoryCoverage,
        service: { state: 'present', matches: [guest] },
      }).status).toBe('unknown')
    }
  })

  it('marks multiple matches ambiguous and never chooses one', () => {
    expect(buildHisRouteGuestMapping({
      serviceId: 'docker', inventoryCoverage: 'complete',
      service: { state: 'multiple', matches: [guest, { ...guest, serverId: 'srv-2', vmid: 103 }] },
    }).status).toBe('ambiguous')
  })

  it('distinguishes an absent service from an unknown one', () => {
    expect(buildHisRouteGuestMapping({
      serviceId: 'monitor', inventoryCoverage: 'complete',
      service: { state: 'absent', matches: [] },
    })).toEqual({ status: 'absent', guests: [] })
    expect(buildHisRouteGuestMapping({
      serviceId: 'monitor', inventoryCoverage: 'partial',
      service: { state: 'absent', matches: [] },
    }).status).toBe('unknown')
  })

  it('does not infer a guest for an unassigned route', () => {
    expect(buildHisRouteGuestMapping({ serviceId: null, inventoryCoverage: 'complete' }))
      .toEqual({ status: 'unassigned', guests: [] })
  })
})
