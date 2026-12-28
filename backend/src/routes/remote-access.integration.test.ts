import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import session from 'express-session'
import { createServer } from 'node:http'
import { csrfProtection } from '../middleware/csrf.js'
import { remoteAccessRouter } from './remote-access.js'

const mocks = vi.hoisted(() => ({
  enabled: false,
  role: 'admin' as 'admin' | 'user',
  user: { role: 'admin' as 'admin' | 'user', sessionVersion: 1 },
  audit: vi.fn(async () => undefined),
}))

vi.mock('../config/env.js', () => ({ env: { PROXUI_GATEWAY_TOKEN: 'a'.repeat(64), PROXUI_REMOTE_ACCESS_DEFAULT: false } }))
vi.mock('../models/User.js', () => ({
  User: { findById: () => ({ select: () => ({ exec: async () => ({ ...mocks.user, role: mocks.role }) }) }) },
}))
vi.mock('../models/RemoteAccessState.js', () => ({
  RemoteAccessState: {
    findOne: () => ({ lean: async () => ({ enabled: mocks.enabled }) }),
    findOneAndUpdate: (_filter: unknown, update: { $set: { enabled: boolean } }) => {
      mocks.enabled = update.$set.enabled
      return { lean: async () => ({ enabled: mocks.enabled }) }
    },
  },
}))
vi.mock('../services/audit/record.js', () => ({ recordAuditEvent: mocks.audit }))

const origin = 'https://proxui.example'
let server: ReturnType<typeof createServer> | undefined

async function startApp(): Promise<string> {
  const app = express()
  app.use(session({ secret: 'remote-access-integration-secret', resave: false, saveUninitialized: false }))
  app.get('/test-login', (req, res, next) => {
    mocks.role = req.query.role === 'user' ? 'user' : 'admin'
    req.session.userId = 'test-admin'
    req.session.sessionVersion = 1
    req.session.save(error => error ? next(error) : res.sendStatus(204))
  })
  app.use(express.json())
  app.use(csrfProtection(origin))
  app.use('/api/remote-access', remoteAccessRouter)
  server = createServer(app)
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.')
  return `http://127.0.0.1:${address.port}`
}

async function login(baseUrl: string, role: 'admin' | 'user' = 'admin'): Promise<string> {
  const response = await fetch(`${baseUrl}/test-login?role=${role}`)
  return response.headers.get('set-cookie')!.split(';')[0]!
}

beforeEach(() => {
  mocks.enabled = false
  mocks.role = 'admin'
  mocks.audit.mockClear()
})

afterEach(async () => {
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()))
  server = undefined
})

describe('remote access gateway integration', () => {
  it('fails closed without the gateway token and follows the persisted switch', async () => {
    const baseUrl = await startApp()
    const deniedWithoutToken = await fetch(`${baseUrl}/api/remote-access/gateway-check`)
    expect(deniedWithoutToken.status).toBe(403)

    const invalidToken = await fetch(`${baseUrl}/api/remote-access/gateway-check`, {
      headers: { 'X-ProxUI-Gateway-Token': 'b'.repeat(64) },
    })
    expect(invalidToken.status).toBe(403)

    const headers = { 'X-ProxUI-Gateway-Token': 'a'.repeat(64) }
    const initiallyDisabled = await fetch(`${baseUrl}/api/remote-access/gateway-check`, { headers })
    expect(initiallyDisabled.status).toBe(403)

    mocks.enabled = true
    const enabled = await fetch(`${baseUrl}/api/remote-access/gateway-check`, { headers })
    expect(enabled.status).toBe(204)
  })

  it('requires an administrator and CSRF proof to change the switch', async () => {
    const baseUrl = await startApp()
    const anonymous = await fetch(`${baseUrl}/api/remote-access`, {
      method: 'PATCH', headers: { Origin: origin, 'X-Proxos-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(anonymous.status).toBe(401)

    const userCookie = await login(baseUrl, 'user')
    const forbidden = await fetch(`${baseUrl}/api/remote-access`, {
      method: 'PATCH', headers: { Cookie: userCookie, Origin: origin, 'X-Proxos-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(forbidden.status).toBe(403)

    const adminCookie = await login(baseUrl, 'admin')
    const updated = await fetch(`${baseUrl}/api/remote-access`, {
      method: 'PATCH', headers: { Cookie: adminCookie, Origin: origin, 'X-Proxos-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(updated.status).toBe(200)
    expect(await updated.json()).toMatchObject({ enabled: true, available: true })
    const gateway = await fetch(`${baseUrl}/api/remote-access/gateway-check`, {
      headers: { 'X-ProxUI-Gateway-Token': 'a'.repeat(64) },
    })
    expect(gateway.status).toBe(204)
    expect(mocks.audit).toHaveBeenCalledOnce()
  })
})
