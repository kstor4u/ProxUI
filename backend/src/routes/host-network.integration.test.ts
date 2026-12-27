import express from 'express'
import session from 'express-session'
import { createServer } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { csrfProtection } from '../middleware/csrf.js'
import { hostNetworkRouter, hostNetworkStatusLimiter } from './host-network.js'

const mockAccess = vi.hoisted(() => ({ role: 'admin', sessionVersion: 1 }))
const mockRoutes = vi.hoisted(() => vi.fn(async () => ({
  apiVersion: 1 as const, available: true as const, partial: false as const,
  observedAt: '2026-01-01T00:00:00.000Z', protectedRoutes: ['10.10.10.0/24'],
})))
const mockPreflight = vi.hoisted(() => vi.fn(async () => ({ success: true as const })))
const mockStatus = vi.hoisted(() => vi.fn(async () => ({
  apiVersion: 1 as const, available: false, partial: false, reason: 'agent-unavailable' as const,
  observedAt: '2026-01-01T00:00:00.000Z', interfaces: [] as never[],
})))

vi.mock('../models/User.js', () => ({
  User: {
    findById: () => ({ select: () => ({ exec: async () => mockAccess }) }),
  },
}))
vi.mock('../services/host-network/status.js', () => ({ getHostNetworkStatus: mockStatus }))
vi.mock('../services/host-network/wireguard-preflight.js', () => ({ preflightHostWireGuardProfile: mockPreflight }))
vi.mock('../services/host-network/routes.js', () => ({ getHostProtectedRoutes: mockRoutes }))
vi.mock('../config/env.js', () => ({ env: { HOST_NETWORK_SOCKET_PATH: '' } }))

const origin = 'https://proxos.example'
let server: ReturnType<typeof createServer> | undefined

async function startTestApp(): Promise<string> {
  const app = express()
  app.use(session({ secret: 'integration-test-secret-long-enough', resave: false, saveUninitialized: false }))
  app.get('/test-session', (req, res, next) => {
    mockAccess.role = req.query.role === 'user' ? 'user' : 'admin'
    req.session.userId = 'test-user'
    req.session.sessionVersion = 1
    req.session.save((error) => error ? next(error) : res.sendStatus(204))
  })
  app.use(express.json({ limit: '16kb' }))
  app.use(csrfProtection(origin))
  app.use('/api/host-network', hostNetworkRouter)
  server = createServer(app)
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port.')
  return `http://127.0.0.1:${address.port}`
}

beforeEach(() => {
  // The limiter is a module singleton; reset the loopback test client between cases.
  hostNetworkStatusLimiter.resetKey('::ffff:127.0.0.1')
  hostNetworkStatusLimiter.resetKey('127.0.0.1')
})

afterEach(async () => {
  mockAccess.role = 'admin'
  mockStatus.mockClear()
  mockPreflight.mockClear()
  mockRoutes.mockClear()
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = undefined
})

describe('host network application authorization integration', () => {
  it('requires a persisted admin role before querying the agent and permits admin reads', async () => {
    const baseUrl = await startTestApp()

    const anonymous = await fetch(`${baseUrl}/api/host-network/status`)
    expect(anonymous.status).toBe(401)
    expect(mockStatus).not.toHaveBeenCalled()

    const login = await fetch(`${baseUrl}/test-session?role=user`)
    const userCookie = login.headers.get('set-cookie')!.split(';')[0]!
    const forbidden = await fetch(`${baseUrl}/api/host-network/status`, { headers: { Cookie: userCookie } })
    expect(forbidden.status).toBe(403)
    expect(mockStatus).not.toHaveBeenCalled()

    const adminLogin = await fetch(`${baseUrl}/test-session?role=admin`)
    const adminCookie = adminLogin.headers.get('set-cookie')!.split(';')[0]!
    const allowed = await fetch(`${baseUrl}/api/host-network/status`, { headers: { Cookie: adminCookie } })
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toMatchObject({ available: false, reason: 'agent-unavailable' })
    expect(mockStatus).toHaveBeenCalledOnce()

    for (let request = 1; request < 30; request += 1) {
      const withinLimit = await fetch(`${baseUrl}/api/host-network/status`, { headers: { Cookie: adminCookie } })
      expect(withinLimit.status).toBe(200)
    }
    const rateLimited = await fetch(`${baseUrl}/api/host-network/status`, { headers: { Cookie: adminCookie } })
    expect(rateLimited.status).toBe(429)
    expect(mockStatus).toHaveBeenCalledTimes(30)
  })


  it('requires an authenticated administrator before reading protected host routes', async () => {
    const baseUrl = await startTestApp()
    const anonymous = await fetch(`${baseUrl}/api/host-network/routes`)
    expect(anonymous.status).toBe(401)
    expect(mockRoutes).not.toHaveBeenCalled()

    const login = await fetch(`${baseUrl}/test-session?role=user`)
    const userCookie = login.headers.get('set-cookie')!.split(';')[0]!
    const forbidden = await fetch(`${baseUrl}/api/host-network/routes`, { headers: { Cookie: userCookie } })
    expect(forbidden.status).toBe(403)
    expect(mockRoutes).not.toHaveBeenCalled()

    const adminLogin = await fetch(`${baseUrl}/test-session?role=admin`)
    const adminCookie = adminLogin.headers.get('set-cookie')!.split(';')[0]!
    const allowed = await fetch(`${baseUrl}/api/host-network/routes`, { headers: { Cookie: adminCookie } })
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toMatchObject({ protectedRoutes: ['10.10.10.0/24'], partial: false })
    expect(mockRoutes).toHaveBeenCalledOnce()
  })


  it('requires an authenticated administrator and CSRF marker before WireGuard preflight', async () => {
    const baseUrl = await startTestApp()
    const profile = {
      interfaceName: 'wg0', addresses: ['10.8.0.2/32'],
      peerPublicKey: Buffer.alloc(32, 7).toString('base64'),
      endpoint: { host: 'vpn.example.net', port: 51820 },
      allowedIps: ['10.8.0.0/24'],
    }
    const anonymous = await fetch(`${baseUrl}/api/host-network/wireguard/preflight`, {
      method: 'POST', headers: { Origin: origin, 'X-Proxos-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    })
    expect(anonymous.status).toBe(401)
    expect(mockPreflight).not.toHaveBeenCalled()

    const userLogin = await fetch(`${baseUrl}/test-session?role=user`)
    const userCookie = userLogin.headers.get('set-cookie')!.split(';')[0]!
    const forbidden = await fetch(`${baseUrl}/api/host-network/wireguard/preflight`, {
      method: 'POST', headers: { Cookie: userCookie, Origin: origin, 'X-Proxos-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    })
    expect(forbidden.status).toBe(403)
    expect(mockPreflight).not.toHaveBeenCalled()

    const adminLogin = await fetch(`${baseUrl}/test-session?role=admin`)
    const adminCookie = adminLogin.headers.get('set-cookie')!.split(';')[0]!
    const allowed = await fetch(`${baseUrl}/api/host-network/wireguard/preflight`, {
      method: 'POST', headers: { Cookie: adminCookie, Origin: origin, 'X-Proxos-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    })
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toEqual({ success: true })
    expect(mockPreflight).toHaveBeenCalledOnce()
    expect(mockPreflight).toHaveBeenCalledWith('', profile)
  })

  it('applies the application CSRF middleware to unsafe methods before route dispatch', async () => {
    const baseUrl = await startTestApp()
    const response = await fetch(`${baseUrl}/api/host-network/status`, {
      method: 'POST', headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(response.status).toBe(403)
    expect(mockStatus).not.toHaveBeenCalled()
  })
})
