export type OverviewStatus = 'online' | 'offline' | 'partial' | 'unknown'

export function overviewStatusLabel(status: OverviewStatus, locale: 'fr' | 'en' = 'fr'): string {
  if (locale === 'en') return status === 'online' ? 'Online' : status === 'offline' ? 'Offline' : status === 'partial' ? 'Partial' : 'Unknown'
  return status === 'online' ? 'En ligne' : status === 'offline' ? 'Indisponible' : status === 'partial' ? 'Partiel' : 'Inconnu'
}

export function overviewGuestCount(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : String(value)
}

export function overviewPercent(value: number | undefined | null): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : Math.round(value) + '%'
}

export function formatBytes(value: number | null | undefined): string {
  if (value === undefined || value === null || !Number.isFinite(value) || value < 0) return '—'
  const units = ['o', 'Ko', 'Mo', 'Go', 'To']
  let amount = value
  let unitIndex = 0
  while (amount >= 1024 && unitIndex < units.length - 1) {
    amount /= 1024
    unitIndex += 1
  }
  return amount.toFixed(1) + ' ' + units[unitIndex]
}

export function overviewMemory(used: number | undefined | null, total: number | undefined | null): string {
  if (used === null || used === undefined || total === null || total === undefined || total <= 0) return '—'
  return formatBytes(used) + ' / ' + formatBytes(total)
}
