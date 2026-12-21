import { describe, expect, it } from 'vitest'
import {
  findDuplicateHisRuntimeInstances,
  hisRuntimeRegistryEntrySchema,
  resolveHisRuntimeState,
  type HisRuntimeRegistryEntry,
} from './runtime.js'

const now = Date.parse('2026-12-21T12:00:00.000Z')
const entry: HisRuntimeRegistryEntry = {
  schemaVersion: 1,
  serviceId: 'webapps',
  instanceId: 'webapp:notes:01',
  relation: 'standalone',
  guest: { serverId: 'pve-main', type: 'ct', id: 205 },
  source: 'his-installer',
  discoveredAt: '2026-12-21T11:00:00.000Z',
  lastSeenAt: '2026-12-21T11:59:00.000Z',
  observations: {
    guest: { state: 'running', observedAt: '2026-12-21T11:59:30.000Z', maxAgeSeconds: 120 },
    service: { state: 'healthy', observedAt: '2026-12-21T11:58:00.000Z', maxAgeSeconds: 300 },
    version: { value: '1.4.2', observedAt: '2026-12-21T11:55:00.000Z', maxAgeSeconds: 3600 },
  },
}

describe('HIS runtime registry contract', () => {
  it('accepts a dynamic standalone instance with explicit guest identity', () => {
    expect(hisRuntimeRegistryEntrySchema.safeParse(entry).success).toBe(true)
  })

  it('requires an explicit parent for embedded components', () => {
    expect(hisRuntimeRegistryEntrySchema.safeParse({ ...entry, relation: 'embedded' }).success).toBe(false)
    expect(hisRuntimeRegistryEntrySchema.safeParse({ ...entry, relation: 'embedded', parentInstanceId: 'swag:main' }).success).toBe(true)
  })

  it('rejects parent references on standalone instances and unknown fields', () => {
    expect(hisRuntimeRegistryEntrySchema.safeParse({ ...entry, parentInstanceId: 'swag:main' }).success).toBe(false)
    expect(hisRuntimeRegistryEntrySchema.safeParse({ ...entry, shell: 'id' }).success).toBe(false)
  })

  it('keeps guest, service and version states independent', () => {
    const result = resolveHisRuntimeState(entry, now)
    expect(result.guest).toEqual({ state: 'running', freshness: 'fresh' })
    expect(result.service).toEqual({ state: 'healthy', freshness: 'fresh' })
    expect(result.version).toEqual({ value: '1.4.2', freshness: 'fresh' })
  })

  it('preserves explicit version provenance without requiring legacy records to have it', () => {
    const withSource = { ...entry, observations: { ...entry.observations, version: { ...entry.observations.version!, source: 'package-manager' as const } } }
    expect(resolveHisRuntimeState(withSource, now).version).toEqual({ value: '1.4.2', source: 'package-manager', freshness: 'fresh' })
  })

  it('does not infer service health from a running guest', () => {
    const { service: _service, ...observations } = entry.observations
    const result = resolveHisRuntimeState({ ...entry, observations }, now)
    expect(result.guest.state).toBe('running')
    expect(result.service).toEqual({ state: 'unknown', freshness: 'unknown' })
  })

  it('marks each dimension stale independently and hides stale version values', () => {
    const stale = {
      ...entry,
      observations: {
        ...entry.observations,
        guest: { ...entry.observations.guest!, observedAt: '2026-12-21T11:50:00.000Z' },
      },
    }
    const result = resolveHisRuntimeState(stale, now)
    expect(result.guest).toEqual({ state: 'unknown', freshness: 'stale' })
    expect(result.service.state).toBe('healthy')
    expect(result.version.value).toBe('1.4.2')
  })

  it('treats future observations as unknown', () => {
    const future = { ...entry, observations: { ...entry.observations, service: { ...entry.observations.service!, observedAt: '2026-12-21T12:01:00.000Z' } } }
    expect(resolveHisRuntimeState(future, now).service).toEqual({ state: 'unknown', freshness: 'unknown' })
  })

  it('reports duplicate instance IDs instead of selecting a record', () => {
    expect(findDuplicateHisRuntimeInstances([entry, { ...entry, serviceId: 'another-service' }])).toEqual(['webapp:notes:01'])
    expect(findDuplicateHisRuntimeInstances([entry])).toEqual([])
  })
})
