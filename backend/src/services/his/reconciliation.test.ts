import { describe, expect, it } from 'vitest'
import { Types } from 'mongoose'
import { buildHisPostconditionReceipt } from './reconciliation.js'
import type { HisRuntimeRegistryEntry } from './runtime.js'
import type { HisProxmoxServerInventory } from './inventory.js'

const now = Date.parse('2026-12-21T20:00:00.000Z')
const serverId = new Types.ObjectId().toHexString()
const plan = {
  _id: new Types.ObjectId(),
  ownerId: new Types.ObjectId(),
  planDigest: 'a'.repeat(64),
  status: 'execution-ambiguous',
  intent: {
    serviceId: 'swag',
    operation: 'install' as const,
    target: { serverId, guestType: 'ct' as const, guestId: 101, instanceId: 'swag-ct101' },
  },
}
const runtimeEntry: HisRuntimeRegistryEntry = {
  schemaVersion: 1,
  serviceId: 'swag',
  instanceId: 'swag-ct101',
  relation: 'standalone',
  guest: { serverId, type: 'ct', id: 101 },
  source: 'his-agent',
  discoveredAt: new Date(now - 60_000).toISOString(),
  lastSeenAt: new Date(now - 10_000).toISOString(),
  observations: {
    guest: { state: 'running', observedAt: new Date(now - 5_000).toISOString(), maxAgeSeconds: 120 },
    service: { state: 'healthy', observedAt: new Date(now - 5_000).toISOString(), maxAgeSeconds: 120 },
  },
}
const completeServer: HisProxmoxServerInventory = {
  id: serverId,
  name: 'pve-test',
  status: 'online',
  expectedNodes: 1,
  queriedNodes: 1,
  guests: [{ serverId, serverName: 'pve-test', node: 'pve', type: 'ct', vmid: 101, status: 'running' }],
}

describe('HIS postcondition receipts', () => {
  it('passes only for an exact guest, unique runtime identity and fresh healthy service observation', () => {
    const receipt = buildHisPostconditionReceipt({ plan, runtimeEntries: [runtimeEntry], servers: [completeServer], now })
    expect(receipt.result).toBe('passed')
    expect(receipt.planDigest).toBe(plan.planDigest)
    expect(receipt.target).toMatchObject({ serverId: new Types.ObjectId(serverId), guestType: 'ct', guestId: 101, instanceId: 'swag-ct101' })
    expect(receipt.checks.every(check => check.state === 'passed')).toBe(true)
    expect(receipt.evidenceDigest).toMatch(/^[a-f0-9]{64}$/)
  })

  it('does not pass with stale service evidence', () => {
    const stale = {
      ...runtimeEntry,
      observations: {
        ...runtimeEntry.observations,
        service: { state: 'healthy' as const, observedAt: new Date(now - 300_000).toISOString(), maxAgeSeconds: 120 },
      },
    }
    const receipt = buildHisPostconditionReceipt({ plan, runtimeEntries: [stale], servers: [completeServer], now })
    expect(receipt.result).toBe('unknown')
    expect(receipt.checks.find(check => check.code === 'service-health-fresh')?.state).toBe('unknown')
  })

  it('does not infer absence from a partial inventory', () => {
    const partial = { ...completeServer, status: 'partial' as const, queriedNodes: 0, guests: [] }
    const receipt = buildHisPostconditionReceipt({ plan, runtimeEntries: [], servers: [partial], now })
    expect(receipt.result).toBe('unknown')
    expect(receipt.checks.find(check => check.code === 'target-guest-present')?.state).toBe('unknown')
  })

  it('does not claim applied for operations without a specific postcondition contract', () => {
    const reconfigurePlan = { ...plan, intent: { ...plan.intent, operation: 'reconfigure' as const } }
    const receipt = buildHisPostconditionReceipt({ plan: reconfigurePlan, runtimeEntries: [runtimeEntry], servers: [completeServer], now })
    expect(receipt.result).toBe('unknown')
    expect(receipt.checks.find(check => check.code === 'operation-postcondition-supported')?.state).toBe('unknown')
  })

  it('rejects duplicate runtime identities instead of selecting one', () => {
    const receipt = buildHisPostconditionReceipt({ plan, runtimeEntries: [runtimeEntry, runtimeEntry], servers: [completeServer], now })
    expect(receipt.result).toBe('failed')
    expect(receipt.checks.find(check => check.code === 'runtime-instance-exact')?.state).toBe('failed')
  })
})
