import { describe, expect, it } from 'vitest'
import { classifyHisVersionObservationFreshness } from './version-source-sync.js'

describe('HIS version observation cache freshness', () => {
  const now = new Date('2026-12-22T12:00:00.000Z')

  it('distinguishes fresh, stale, future and invalid observations', () => {
    expect(classifyHisVersionObservationFreshness('2026-12-22T11:30:00.000Z', 3600, now)).toBe('fresh')
    expect(classifyHisVersionObservationFreshness('2026-12-22T10:00:00.000Z', 3600, now)).toBe('stale')
    expect(classifyHisVersionObservationFreshness('2026-12-22T12:01:00.000Z', 3600, now)).toBe('stale')
    expect(classifyHisVersionObservationFreshness('not-a-date', 3600, now)).toBe('stale')
  })

  it('rejects invalid freshness windows rather than treating cache as current', () => {
    expect(classifyHisVersionObservationFreshness('2026-12-22T11:59:00.000Z', 1, now)).toBe('stale')
    expect(classifyHisVersionObservationFreshness('2026-12-22T11:59:00.000Z', 86400, now)).toBe('fresh')
  })
})
