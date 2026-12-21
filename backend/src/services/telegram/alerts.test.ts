import { describe, expect, it } from 'vitest'
import { DEFAULT_STORAGE_ALERT_THRESHOLDS, parseStorageAlertThresholds, storageAlertSeverity } from './alerts.js'

describe('Telegram storage alert thresholds', () => {
  it('uses the existing defaults and accepts valid integer thresholds', () => {
    expect(DEFAULT_STORAGE_ALERT_THRESHOLDS).toEqual({ warning: 80, critical: 90 })
    expect(parseStorageAlertThresholds('75', '92')).toEqual({ warning: 75, critical: 92 })
    expect(parseStorageAlertThresholds('1', '100')).toEqual({ warning: 1, critical: 100 })
  })

  it('rejects malformed, out-of-range, or unordered thresholds', () => {
    expect(parseStorageAlertThresholds('75.5', '90')).toBeNull()
    expect(parseStorageAlertThresholds('0', '90')).toBeNull()
    expect(parseStorageAlertThresholds('90', '90')).toBeNull()
    expect(parseStorageAlertThresholds('95', '90')).toBeNull()
    expect(parseStorageAlertThresholds('80', '101')).toBeNull()
  })

  it('classifies percentages using the configured boundaries', () => {
    const thresholds = { warning: 75, critical: 92 }
    expect(storageAlertSeverity(74, thresholds)).toBe('normal')
    expect(storageAlertSeverity(75, thresholds)).toBe('warning')
    expect(storageAlertSeverity(91, thresholds)).toBe('warning')
    expect(storageAlertSeverity(92, thresholds)).toBe('critical')
  })
})
