import { describe, expect, it, vi } from 'vitest'
vi.mock('./runtime-registry.js', () => ({ listHisRuntimeEntries: vi.fn() }))
vi.mock('./proxmox-inventory.js', () => ({ fetchHisProxmoxServerInventories: vi.fn() }))
import { buildHisLifecyclePlan } from './orchestration.js'
import type { HisProxmoxServerInventory } from './inventory.js'
import type { HisRuntimeRegistryEntry } from './runtime.js'

const intent = {
  schemaVersion: 1 as const,
  intentId: '4a7b6f0e-38a5-4e16-a4d1-1b9f1a4d5c20',
  serviceId: 'swag' as const,
  operation: 'reconfigure' as const,
  target: { serverId: 'aaaaaaaaaaaaaaaaaaaaaaaa', guestType: 'ct' as const, guestId: 101, instanceId: 'swag:main' },
  parameters: {},
}
const runtime: HisRuntimeRegistryEntry = {
  schemaVersion: 1, serviceId: 'swag', instanceId: 'swag:main', relation: 'standalone',
  guest: { serverId: 'aaaaaaaaaaaaaaaaaaaaaaaa', type: 'ct', id: 101 },
  source: 'his-installer', discoveredAt: '2026-12-21T11:00:00.000Z',
  lastSeenAt: '2026-12-21T11:59:00.000Z', observations: {},
}
const server: HisProxmoxServerInventory = {
  id: 'aaaaaaaaaaaaaaaaaaaaaaaa', name: 'PVE', status: 'online',
  expectedNodes: 1, queriedNodes: 1,
  guests: [{ serverId: 'aaaaaaaaaaaaaaaaaaaaaaaa', serverName: 'PVE', node: 'pve', type: 'ct', vmid: 101, status: 'running' }],
}

describe('HIS lifecycle plan', () => {
  it('creates a reviewable, deterministic plan for a uniquely identified runtime instance', () => {
    const plan = buildHisLifecyclePlan({ intent, runtimeEntries: [runtime], servers: [server], now: Date.parse('2026-12-21T12:00:00.000Z') })
    expect(plan.status).toBe('reviewable')
    expect(plan.preconditions.every((item) => item.state === 'passed')).toBe(true)
    expect(plan.steps).toHaveLength(1)
    expect(plan.executionAvailable).toBe(false)
    expect(plan.requiresHumanApproval).toBe(true)
  })

  it('blocks plans when inventory is partial or the runtime target is absent', () => {
    const partial = { ...server, status: 'partial' as const }
    expect(buildHisLifecyclePlan({ intent, runtimeEntries: [runtime], servers: [partial] }).status).toBe('blocked')
    expect(buildHisLifecyclePlan({ intent, runtimeEntries: [], servers: [server] }).status).toBe('blocked')
  })

  it('requires explicit backup review and a second phrase for removal', () => {
    const removal = { ...intent, operation: 'remove' as const }
    const plan = buildHisLifecyclePlan({ intent: removal, runtimeEntries: [runtime], servers: [server] })
    expect(plan.status).toBe('reviewable')
    expect(plan.requiresSecondConfirmation).toBe(true)
    expect(plan.preconditions.find((item) => item.code === 'backup-reviewed')?.state).toBe('acknowledgement-required')
  })

  it('does not silently create an embedded guest', () => {
    const embedded = { ...intent, serviceId: 'crowdsec' as const, operation: 'install' as const, target: { ...intent.target, instanceId: 'crowdsec:swag', guestId: 101 } }
    const plan = buildHisLifecyclePlan({ intent: embedded, runtimeEntries: [], servers: [server] })
    expect(plan.steps[0]?.target.guestId).toBe(101)
    const componentStep = plan.steps.find((step) => step.serviceId === 'crowdsec')
    expect(componentStep?.operation).toBe('install')
    expect(componentStep?.reason).toContain('intégré')
  })


  it('blocks new standalone guest creation until capacity is actually verified', () => {
    const install = { ...intent, operation: 'install' as const }
    const plan = buildHisLifecyclePlan({ intent: install, runtimeEntries: [], servers: [{ ...server, guests: [] }] })
    expect(plan.status).toBe('blocked')
    expect(plan.preconditions.find((item) => item.code === 'target-capacity-available')?.state).toBe('unknown')
  })

  it('does not treat the same instance label on another server as a duplicate target', () => {
    const otherServerRuntime = { ...runtime, guest: { ...runtime.guest, serverId: 'bbbbbbbbbbbbbbbbbbbbbbbb' } }
    const plan = buildHisLifecyclePlan({ intent, runtimeEntries: [runtime, otherServerRuntime], servers: [server] })
    expect(plan.preconditions.find((item) => item.code === 'runtime-instance-unambiguous')?.state).toBe('passed')
  })

  it('keeps unsupported update blocked by the catalogue contract', () => {
    const update = { ...intent, operation: 'update' as const }
    expect(() => buildHisLifecyclePlan({ intent: update, runtimeEntries: [runtime], servers: [server] })).toThrow(/non déclarée/)
  })
})
