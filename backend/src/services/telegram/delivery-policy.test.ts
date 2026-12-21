import { describe, expect, it } from 'vitest'
import { canRetryNotification, isNotificationRateLimited } from './delivery-policy.js'

describe('notification delivery policy', () => {
  it('applies the per-user hourly limit', () => {
    expect(isNotificationRateLimited(19, 20)).toBe(false)
    expect(isNotificationRateLimited(20, 20)).toBe(true)
  })

  it('does not retry delivered or rate-limited notifications', () => {
    expect(canRetryNotification('sent', 1, null)).toBe(false)
    expect(canRetryNotification('suppressed', 1, null)).toBe(false)
  })

  it('retries failed or interrupted delivery only after the cooldown and within the attempt budget', () => {
    const now = new Date('2026-12-21T20:00:00.000Z')
    expect(canRetryNotification('pending', 0, null, now)).toBe(true)
    expect(canRetryNotification('failed', 1, new Date('2026-12-21T19:54:00.000Z'), now)).toBe(true)
    expect(canRetryNotification('failed', 1, new Date('2026-12-21T19:59:00.000Z'), now)).toBe(false)
    expect(canRetryNotification('failed', 3, new Date('2026-12-21T19:50:00.000Z'), now)).toBe(false)
  })
})
