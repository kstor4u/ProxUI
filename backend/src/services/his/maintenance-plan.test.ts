import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { hisServices } from './catalog.js'
import { buildHisMaintenancePlan, type HisMaintenancePlanInput } from './maintenance-plan.js'

const now = new Date('2026-12-27T12:00:00.000Z')
const observedAt = '2026-12-27T11:00:00.000Z'
const input: HisMaintenancePlanInput = {
  service: hisServices.find((item) => item.id === 'node')!,
  entry: {
    schemaVersion: 1, serviceId: 'node', instanceId: 'node-1', relation: 'standalone',
    guest: { serverId: 's1', type: 'ct', id: 107 }, source: 'his-agent', discoveredAt: observedAt, lastSeenAt: observedAt,
    observations: { version: { value: '1.0.0', source: 'service-probe', observedAt, maxAgeSeconds: 86400 } },
  },
  node: 'pve',
  available: { value: '1.1.0', source: 'github-release', sourceKind: 'github-release', sourceId: 'a/b', status: 'ok', observedAt, maxAgeSeconds: 86400 },
  backupPolicy: { enabled: true, maxAgeDays: 7, minimumArchives: 2 },
}
const build = (change: Partial<HisMaintenancePlanInput> = {}) => buildHisMaintenancePlan({ ...input, ...change }, now)

describe('maintenance plan', () => {
  it('is deterministic, never executable and complete', () => {
    const plan = build()
    expect(build().digest).toBe(plan.digest)
    expect(plan.content).toMatchObject({ executionAvailable: false, target: { guestId: 107, node: 'pve' }, backup: { required: true } })
    expect(plan.content.rollback.length).toBeGreaterThan(0)
  })

  it('changes digest with version, inventory or policy', () => {
    const digest = build().digest
    expect(build({ available: { ...input.available!, value: '1.2.0' } }).digest).not.toBe(digest)
    expect(build({ node: 'pve2' }).digest).not.toBe(digest)
    expect(build({ backupPolicy: { enabled: true, maxAgeDays: 1, minimumArchives: 2 } }).digest).not.toBe(digest)
  })

  it.each([
    ['invisible target', { node: undefined }],
    ['no available version', { available: undefined }],
    ['source error', { available: { ...input.available!, status: 'source_error' as const } }],
    ['stale evidence', { available: { ...input.available!, observedAt: '2026-12-01T00:00:00.000Z' } }],
    ['no newer version', { available: { ...input.available!, value: '1.0.0' } }],
  ])('refuses a plan for %s', (_label, change) => {
    expect(() => build(change)).toThrow()
  })

  it('flags a missing backup policy as an unmet precondition', () => {
    expect(build({ backupPolicy: undefined }).content.preconditions).toContainEqual({ id: 'backup-policy-enabled', met: false })
  })

  it('offers no mutating remote call or shell', () => {
    for (const file of ['./maintenance-plan.ts', './maintenance-plans.ts', '../../routes/his-maintenance.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8')
      expect(source).not.toMatch(/child_process|submitHis|\.post<|createGuest|restoreGuest|\/execute/)
    }
  })
})
