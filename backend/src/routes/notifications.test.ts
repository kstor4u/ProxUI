import { describe, expect, it, vi } from 'vitest'
import { requireAuth } from '../middleware/require-auth.js'
import { notificationsRouter } from './notifications.js'

vi.mock('../models/NotificationDelivery.js', () => ({
  NotificationDelivery: { find: vi.fn(), countDocuments: vi.fn() },
}))
vi.mock('../models/TelegramAlertSubscription.js', () => ({
  TelegramAlertSubscription: { findOne: vi.fn(), findOneAndUpdate: vi.fn() },
}))
vi.mock('../models/TelegramEventState.js', () => ({
  TelegramEventState: { updateOne: vi.fn() },
}))

describe('notification routes', () => {
  it('requires authentication for every notification route', () => {
    expect(notificationsRouter.stack[0]?.handle).toBe(requireAuth)
  })

  it('exposes owner-scoped history and preference endpoints only', () => {
    const routes = notificationsRouter.stack.filter(layer => layer.route)
    expect(routes.map(layer => layer.route?.path)).toEqual(['/', '/preferences', '/preferences'])
    const listMethods = routes[0]?.route as unknown as { methods?: Record<string, boolean> }
    const preferencesMethods = routes[1]?.route as unknown as { methods?: Record<string, boolean> }
    const updateMethods = routes[2]?.route as unknown as { methods?: Record<string, boolean> }
    expect(listMethods?.methods?.get).toBe(true)
    expect(preferencesMethods?.methods?.get).toBe(true)
    expect(updateMethods?.methods?.patch).toBe(true)
    for (const layer of routes) expect(layer.route?.stack).toHaveLength(1)
  })
})
