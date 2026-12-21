export type NotificationDeliveryStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'suppressed'

export function isNotificationRateLimited(sentInLastHour: number, maxPerHour: number): boolean {
  return sentInLastHour >= maxPerHour
}

export function canRetryNotification(
  status: NotificationDeliveryStatus,
  attempts: number,
  lastAttemptAt: Date | null,
  now = new Date(),
): boolean {
  if (status === 'sent' || status === 'suppressed' || attempts >= 3) return false
  if (!lastAttemptAt) return true
  return now.getTime() - lastAttemptAt.getTime() >= 5 * 60_000
}
