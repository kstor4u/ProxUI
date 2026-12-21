export type NodeAvailability = 'online' | 'offline'

export function nodeStateTransition(previous: string | undefined, current: string): NodeAvailability | null {
  if (current !== 'online' && current !== 'offline') return null
  if (previous === undefined || previous === current) return null
  return current
}

export function isTaskCompletion(status: string): boolean {
  return status === 'stopped'
}
