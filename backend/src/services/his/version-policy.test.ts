import { describe, expect, it } from 'vitest'
import { compareHisVersions, type HisVersionEvidence } from './version-policy.js'

const evidence = (value: string): HisVersionEvidence => ({
  value, source: 'his-installer', observedAt: '2026-12-21T12:00:00.000Z', maxAgeSeconds: 3600,
})

describe('HIS version evidence policy', () => {
  it('compares fresh semantic versions and prereleases', () => {
    const now = Date.parse('2026-12-21T12:30:00.000Z')
    expect(compareHisVersions(evidence('1.2.3'), evidence('1.2.4'), now)).toBe('update-available')
    expect(compareHisVersions(evidence('1.2.4'), evidence('1.2.4'), now)).toBe('current')
    expect(compareHisVersions(evidence('1.2.5'), evidence('1.2.4'), now)).toBe('installed-newer')
    expect(compareHisVersions(evidence('2.0.0-rc.1'), evidence('2.0.0'), now)).toBe('update-available')
  })

  it('returns unknown for missing, stale, future or non-semver evidence', () => {
    const now = Date.parse('2026-12-21T12:30:00.000Z')
    expect(compareHisVersions(undefined, evidence('1.2.4'), now)).toBe('unknown')
    expect(compareHisVersions(evidence('1.2.3'), evidence('latest'), now)).toBe('unknown')
    expect(compareHisVersions(evidence('1.2.3'), { ...evidence('1.2.4'), observedAt: '2026-12-21T10:00:00.000Z' }, now)).toBe('unknown')
    expect(compareHisVersions(evidence('1.2.3'), { ...evidence('1.2.4'), observedAt: '2026-12-21T13:00:00.000Z' }, now)).toBe('unknown')
  })
})
