import { describe, expect, it, vi } from 'vitest'
import { requireAuth } from '../middleware/require-auth.js'
import { notificationsRouter } from './notifications.js'

vi.mock('../models/NotificationDelivery.js', () => ({
  NotificationDelivery: { find: vi.fn(), countDocuments: vi.fn() },
}))
vi.mock('../models/TelegramAlertSubscription.js', () => ({
  TelegramAlertSubscription: { findOne: vi.fn(), findOneAndUpdate: vi.fn() },
}))

describe('notification routes', () => {
  it('requires authentication for every notification route', () => {
    expect(notificationsRouter.stack[0]?.handle).toBe(requireAuth)
  })

  it('exposes owner-scoped history and preference endpoints only', () => {
    const routes = notificationsRouter.stack.filter(layer => layer.route)
    expect(routes.map(layer => layer.route?.path)).toEqual(['/', '/preferences', '/preferences'])
    expect(routes.map(layer => Object.keys(layer.route?.methods ?? {}))).toEqual([['get'], ['get'], ['patch']])
    for (const layer of routes) expect(layer.route?.stack).toHaveLength(1)
  })
})
