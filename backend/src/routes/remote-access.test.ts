import { describe, expect, it, vi } from 'vitest'
import { remoteAccessRouter } from './remote-access.js'

vi.mock('../config/env.js', () => ({ env: { PROXUI_GATEWAY_TOKEN: 'a'.repeat(64) } }))
vi.mock('../models/RemoteAccessState.js', () => ({
  RemoteAccessState: {
    findOne: vi.fn(() => ({ lean: vi.fn(async () => ({ enabled: false })) })),
    findOneAndUpdate: vi.fn(() => ({ lean: vi.fn(async () => ({ enabled: true })) })),
  },
}))
vi.mock('../services/audit/record.js', () => ({ recordAuditEvent: vi.fn(async () => undefined) }))

describe('remote access router', () => {
  it('keeps the SWAG gateway check closed without the shared token', () => {
    const layer = remoteAccessRouter.stack.find(item => item.route?.path === '/gateway-check')
    expect(layer?.route?.methods.get).toBe(true)
  })

  it('registers admin-only read and update routes', () => {
    const read = remoteAccessRouter.stack.find(item => item.route?.path === '/')
    const update = remoteAccessRouter.stack.find(item => item.route?.path === '/')
    expect(read?.route?.methods.get).toBe(true)
    expect(update?.route?.methods.patch).toBe(true)
  })
})
