import { describe, expect, it } from 'vitest'
import { formatBytes, overviewGuestCount, overviewMemory, overviewPercent, overviewStatusLabel } from './overview'

describe('overview display helpers', () => {
  it('labels server and node states in French', () => {
    expect(overviewStatusLabel('partial')).toBe('Partiel')
    expect(overviewStatusLabel('unknown')).toBe('Inconnu')
  })

  it('distinguishes known zero counts from unavailable counts', () => {
    expect(overviewGuestCount(0)).toBe('0')
    expect(overviewGuestCount(null)).toBe('—')
  })

  it('formats percentages and preserves missing values', () => {
    expect(overviewPercent(41.6)).toBe('42%')
    expect(overviewPercent(Number.NaN)).toBe('—')
    expect(overviewPercent(undefined)).toBe('—')
  })

  it('formats memory totals and rejects incomplete or invalid byte values', () => {
    expect(overviewMemory(1024, 4096)).toBe('1.0 Ko / 4.0 Ko')
    expect(overviewMemory(1024, 0)).toBe('—')
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('—')
  })
})
