import { describe, expect, it } from 'vitest'
import { compareHisVersions, type HisVersionEvidence } from './version-policy.js'

const evidence = (value: string, observedAt = '2026-12-21T12:00:00.000Z'): HisVersionEvidence => ({
  value, source: 'his-installer', observedAt, maxAgeSeconds: 3600,
})

describe('HIS version evidence policy', () => {
  const now = Date.parse('2026-12-21T12:30:00.000Z')

  it('distinguishes update, current and installed-ahead states using semantic versions', () => {
    expect(compareHisVersions(evidence('1.2.3'), evidence('1.2.4'), now)).toBe('update_available')
    expect(compareHisVersions(evidence('1.2.4'), evidence('1.2.4'), now)).toBe('current')
    expect(compareHisVersions(evidence('1.2.5'), evidence('1.2.4'), now)).toBe('ahead')
    expect(compareHisVersions(evidence('2.0.0-rc.1'), evidence('2.0.0'), now)).toBe('update_available')
  })

  it('reports stale evidence separately from absent evidence', () => {
    expect(compareHisVersions(evidence('1.2.3'), evidence('1.2.4', '2026-12-21T10:00:00.000Z'), now)).toBe('stale')
    expect(compareHisVersions(undefined, evidence('1.2.4'), now)).toBe('unknown')
    expect(compareHisVersions(evidence('1.2.3'), evidence('1.2.4', '2026-12-21T13:00:00.000Z'), now)).toBe('stale')
  })

  it('reports unsupported version formats and source errors without a false comparison', () => {
    expect(compareHisVersions(evidence('v1'), evidence('1.2.4'), now)).toBe('unsupported')
    expect(compareHisVersions(evidence('1.2.3'), evidence('1.2.4'), now, 'source_error')).toBe('source_error')
    expect(compareHisVersions(evidence('1.2.3'), evidence('1.2.4'), now, 'unsupported')).toBe('unsupported')
  })
})
