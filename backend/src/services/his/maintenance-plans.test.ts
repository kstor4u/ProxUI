import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ plan: null as any, available: '1.1.0', sourceEnabled: true, updates: [] as any[] }))
const observedAt = () => new Date(Date.now() - 1000).toISOString()

vi.mock('../../models/HisMaintenancePlan.js', () => ({ HisMaintenancePlan: {
  findOne: () => ({ lean: async () => state.plan }),
  findOneAndUpdate: (_filter: any, update: any) => ({ select: () => ({ lean: async () => {
    state.plan = update.$setOnInsert ? { ...update.$setOnInsert } : { ...state.plan, ...update.$set }
    return state.plan
  } }) }),
  updateOne: async (_filter: any, update: any) => { state.updates.push(update); state.plan = { ...state.plan, ...update.$set } },
} }))
vi.mock('../../models/HisVersionObservation.js', () => ({ HisVersionObservation: {
  findOne: () => ({ lean: async () => ({ value: state.available, status: 'ok', observedAt: observedAt(), maxAgeSeconds: 3600, sourceKind: 'github-release', sourceId: 'a/b' }) }),
} }))
vi.mock('../../models/HisVersionSourcePolicy.js', () => ({ HisVersionSourcePolicy: {
  findOne: () => ({ lean: async () => ({ enabled: state.sourceEnabled, maxAgeSeconds: 3600 }) }),
} }))
vi.mock('./backup-policies.js', () => ({ listHisBackupPolicies: async () => [{ serviceId: 'node', enabled: true, maxAgeDays: 7, minimumArchives: 1 }] }))
vi.mock('./proxmox-inventory.js', () => ({ fetchHisProxmoxServerInventories: async () => [{
  id: 's1', name: 'pve', status: 'online', guests: [{ serverId: 's1', serverName: 'pve', node: 'pve', type: 'ct', vmid: 107, status: 'running' }],
}] }))
vi.mock('./runtime-registry.js', () => ({ listHisRuntimeEntries: async () => [{
  schemaVersion: 1, serviceId: 'node', instanceId: 'node-1', relation: 'standalone', guest: { serverId: 's1', type: 'ct', id: 107 },
  source: 'his-agent', discoveredAt: observedAt(), lastSeenAt: observedAt(),
  observations: { version: { value: '1.0.0', observedAt: observedAt(), maxAgeSeconds: 3600 } },
}] }))

const { approveHisMaintenancePlan, createHisMaintenancePlan } = await import('./maintenance-plans.js')
const owner = '64b000000000000000000001'
const planId = '64b000000000000000000009'
const request = { instanceId: 'node-1', sourceKind: 'github-release', sourceId: 'a/b' }

describe('maintenance plan approval', () => {
  beforeEach(() => { state.plan = null; state.available = '1.1.0'; state.sourceEnabled = true; state.updates = [] })

  it('approves only the reviewed digest', async () => {
    const plan = await createHisMaintenancePlan(owner, request) as any
    await expect(approveHisMaintenancePlan(owner, planId, 'f'.repeat(64))).rejects.toMatchObject({ code: 'conflict' })
    await expect(approveHisMaintenancePlan(owner, planId, plan.digest)).resolves.toMatchObject({ state: 'approved' })
    await expect(approveHisMaintenancePlan(owner, planId, plan.digest)).rejects.toMatchObject({ code: 'conflict' })
  })

  it('invalidates the draft when the observed version changed', async () => {
    const plan = await createHisMaintenancePlan(owner, request) as any
    state.available = '2.0.0'
    await expect(approveHisMaintenancePlan(owner, planId, plan.digest)).rejects.toMatchObject({ code: 'conflict' })
    expect(state.plan.state).toBe('invalidated')
  })

  it('invalidates the draft when its version source is disabled', async () => {
    const plan = await createHisMaintenancePlan(owner, request) as any
    state.sourceEnabled = false
    await expect(approveHisMaintenancePlan(owner, planId, plan.digest)).rejects.toMatchObject({ code: 'conflict' })
    expect(state.plan.state).toBe('invalidated')
  })

  it('refuses an expired draft', async () => {
    const plan = await createHisMaintenancePlan(owner, request) as any
    const later = new Date(Date.now() + 25 * 60 * 60 * 1000)
    await expect(approveHisMaintenancePlan(owner, planId, plan.digest, later)).rejects.toMatchObject({ code: 'conflict' })
  })
})
