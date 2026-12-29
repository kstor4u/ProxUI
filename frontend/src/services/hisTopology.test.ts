import { describe, expect, it } from 'vitest'
import { buildHisTopology, type HisTopologyRuntimeEntry } from './hisTopology'

const match = { serverId: 's1', serverName: 'pve', node: 'n1', type: 'ct' as const, vmid: 101, name: 'swag', status: 'running' }
const entry = (serviceId: string, id: number, node?: string, type: 'ct' | 'vm' = 'ct'): HisTopologyRuntimeEntry => ({
  serviceId,
  instanceId: `${serviceId}:${id}`,
  guest: { serverId: 's1', type, id, ...(node ? { node } : {}) },
  state: { service: { state: 'healthy', freshness: 'fresh' }, version: { value: '1.0', freshness: 'stale' } },
})

describe('buildHisTopology', () => {
  it('never turns guest presence into service health', () => {
    const { nodes } = buildHisTopology([{ serviceId: 'swag', matches: [match] }], [])
    expect(nodes[0]?.guests[0]?.services).toEqual([{ key: 'swag', serviceId: 'swag' }])
  })

  it('replaces the presence row with the observed instance and keeps freshness distinct', () => {
    const { nodes } = buildHisTopology([{ serviceId: 'swag', matches: [match] }], [entry('swag', 101)])
    const services = nodes[0]?.guests[0]?.services
    expect(services).toHaveLength(1)
    expect(services?.[0]).toMatchObject({ health: { freshness: 'fresh' }, version: { freshness: 'stale' } })
  })

  it('does not join guests of another type or leave unlocatable entries on a node', () => {
    const { nodes, unplaced } = buildHisTopology([{ serviceId: 'swag', matches: [match] }], [entry('docker', 101, undefined, 'vm')])
    expect(nodes[0]?.guests[0]?.services.map((item) => item.serviceId)).toEqual(['swag'])
    expect(unplaced.map((item) => item.serviceId)).toEqual(['docker'])
  })

  it('places an observed guest absent from the inventory matches when its node is known', () => {
    const { nodes, unplaced } = buildHisTopology([], [entry('docker', 103, 'n2', 'vm')], { s1: 'pve' })
    expect(unplaced).toEqual([])
    expect(nodes[0]).toMatchObject({ serverName: 'pve', node: 'n2', guests: [{ vmid: 103, status: 'unknown' }] })
  })
})
