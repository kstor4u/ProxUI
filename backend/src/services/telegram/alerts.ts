export interface StorageAlertThresholds {
  warning: number
  critical: number
}

export const DEFAULT_STORAGE_ALERT_THRESHOLDS: StorageAlertThresholds = {
  warning: 80,
  critical: 90,
}

export function parseStorageAlertThresholds(warningText: string, criticalText: string): StorageAlertThresholds | null {
  if (!/^\d{1,3}$/.test(warningText) || !/^\d{1,3}$/.test(criticalText)) return null
  const warning = Number(warningText)
  const critical = Number(criticalText)
  if (!Number.isInteger(warning) || !Number.isInteger(critical) || warning < 1 || critical > 100 || warning >= critical) return null
  return { warning, critical }
}

export function storageAlertSeverity(percent: number, thresholds: StorageAlertThresholds): 'normal' | 'warning' | 'critical' {
  if (percent >= thresholds.critical) return 'critical'
  if (percent >= thresholds.warning) return 'warning'
  return 'normal'
}
