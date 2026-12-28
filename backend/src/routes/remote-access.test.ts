import { describe, expect, it, vi } from 'vitest'
import { requireAdmin } from '../middleware/require-admin.js'
import { remoteAccessRouter } from './remote-access.js'

vi.mock('../config/env.js', () => ({ env: { PROXUI_GATEWAY_TOKEN: 'a'.repeat(64), PROXUI_REMOTE_ACCESS_DEFAULT: false } }))
vi.mock('../models/RemoteAccessState.js', () => ({
  RemoteAccessState: {
    findOne: vi.fn(() => ({ lean: vi.fn(async () => ({ enabled: false })) })),
    findOneAndUpdate: vi.fn(() => ({ lean: vi.fn(async () => ({ enabled: true })) })),
  },
}))
vi.mock('../services/audit/record.js', () => ({ recordAuditEvent: vi.fn(async () => undefined) }))

describe('remote access router registration', () => {
  it('keeps the gateway check as a separate internal endpoint', () => {
    const layer = remoteAccessRouter.stack.find(item => item.route?.path === '/gateway-check')
    expect(layer?.route?.stack).toHaveLength(1)
  })

  it('protects both administrator endpoints with the persisted admin guard', () => {
    const rootLayers = remoteAccessRouter.stack.filter(item => item.route?.path === '/')
    expect(rootLayers).toHaveLength(2)
    expect(rootLayers.every(layer => layer.route?.stack[0]?.handle === requireAdmin)).toBe(true)
  })
})
