import { describe, expect, it } from 'vitest'
import { isTaskCompletion, nodeStateTransition } from './events.js'

describe('Telegram event transition rules', () => {
  it('uses the first node observation only as a baseline', () => {
    expect(nodeStateTransition(undefined, 'online')).toBeNull()
  })

  it('ignores unchanged and unknown node states', () => {
    expect(nodeStateTransition('online', 'online')).toBeNull()
    expect(nodeStateTransition('online', 'unknown')).toBeNull()
  })

  it('reports both directions of node availability transitions', () => {
    expect(nodeStateTransition('online', 'offline')).toBe('offline')
    expect(nodeStateTransition('offline', 'online')).toBe('online')
  })

  it('notifies only when a task is stopped', () => {
    expect(isTaskCompletion('running')).toBe(false)
    expect(isTaskCompletion('unknown')).toBe(false)
    expect(isTaskCompletion('stopped')).toBe(true)
  })
})
