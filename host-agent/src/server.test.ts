import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { handleAgentRequest, startAgentServer } from './server.js'
import type { ProtectedRouteSnapshot } from './network-manager-routes.js'

function responseHarness() {
  const response = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: '',
    setHeader(name: string, value: string) { this.headers[name] = value },
    end(value = '') { this.body = value },
  }
  return response
}

describe('host agent read-only protocol', () => {

  it('runs bounded live WireGuard preflight through the local protocol without staging a profile', async () => {
    const profile = {
      interfaceName: 'wg0', addresses: ['10.8.0.2/32'],
      peerPublicKey: Buffer.alloc(32, 7).toString('base64'),
      endpoint: { host: '85.69.95.35', port: 51820 },
      allowedIps: ['10.8.0.0/24'],
    }
    const body = JSON.stringify(profile)
    const routeReader = { readProtectedRoutes: vi.fn(async () => ({
      apiVersion: 1 as const, available: true, partial: false,
      observedAt: '2026-01-01T00:00:00.000Z', protectedRoutes: ['192.168.1.0/24'],
    })) }
    const response = responseHarness()
    const request = {
      method: 'POST', url: '/v1/wireguard/preflight',
      headers: { 'content-length': String(Buffer.byteLength(body)) },
      async *[Symbol.asyncIterator]() { yield Buffer.from(body) },
    }
    await handleAgentRequest(request, response, { readStatus: vi.fn() }, false, routeReader)
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({ success: true })
    expect(routeReader.readProtectedRoutes).toHaveBeenCalledOnce()
  })

  it('rejects oversized or transfer-encoded preflight bodies before reading routes', async () => {
    const routeReader = { readProtectedRoutes: vi.fn() }
    const response = responseHarness()
    await handleAgentRequest({
      method: 'POST', url: '/v1/wireguard/preflight',
      headers: { 'content-length': '16385' },
      async *[Symbol.asyncIterator]() { yield Buffer.from('{}') },
    }, response, { readStatus: vi.fn() }, false, routeReader)
    expect(response.statusCode).toBe(400)
    expect(routeReader.readProtectedRoutes).not.toHaveBeenCalled()

    const chunked = responseHarness()
    await handleAgentRequest({
      method: 'POST', url: '/v1/wireguard/preflight',
      headers: { 'transfer-encoding': 'chunked' },
      async *[Symbol.asyncIterator]() { yield Buffer.from('{}') },
    }, chunked, { readStatus: vi.fn() }, false, routeReader)
    expect(chunked.statusCode).toBe(400)
    expect(routeReader.readProtectedRoutes).not.toHaveBeenCalled()
  })

  it('rejects malformed preflight JSON without exposing the parser error', async () => {
    const routeReader = { readProtectedRoutes: vi.fn() }
    const response = responseHarness()
    await handleAgentRequest({
      method: 'POST', url: '/v1/wireguard/preflight',
      headers: { 'content-length': '1' },
      async *[Symbol.asyncIterator]() { yield Buffer.from('{') },
    }, response, { readStatus: vi.fn() }, false, routeReader)
    expect(response.statusCode).toBe(400)
    expect(response.body).not.toContain('Unexpected')
    expect(routeReader.readProtectedRoutes).not.toHaveBeenCalled()
  })

  it('serves a sanitized protected-route snapshot through the local agent protocol', async () => {
    const snapshot: ProtectedRouteSnapshot = {
      apiVersion: 1, available: true, partial: false, observedAt: '2026-01-01T00:00:00.000Z',
      protectedRoutes: ['10.10.10.0/24', '10.10.10.1/32'],
    }
    const reader = { readStatus: vi.fn() }
    const routeReader = { readProtectedRoutes: vi.fn(async () => snapshot) }
    const response = responseHarness()
    handleAgentRequest({ method: 'GET', url: '/v1/routes' }, response, reader, false, routeReader)
    await vi.waitFor(() => expect(response.statusCode).toBe(200))
    expect(JSON.parse(response.body)).toEqual(snapshot)
    expect(routeReader.readProtectedRoutes).toHaveBeenCalledOnce()
  })

  it('returns unavailable when the protected-route snapshot is incomplete at source', async () => {
    const reader = { readStatus: vi.fn() }
    const routeReader = { readProtectedRoutes: vi.fn(async () => ({
      apiVersion: 1 as const, available: false, partial: false, observedAt: '2026-01-01T00:00:00.000Z',
      protectedRoutes: [],
    })) }
    const response = responseHarness()
    handleAgentRequest({ method: 'GET', url: '/v1/routes' }, response, reader, false, routeReader)
    await vi.waitFor(() => expect(response.statusCode).toBe(503))
    expect(JSON.parse(response.body)).toMatchObject({ available: false, protectedRoutes: [] })
  })

  it('serves only the versioned status endpoint', async () => {
    const status = { apiVersion: 1 as const, available: false, partial: false, reason: 'unsupported-platform' as const, observedAt: '2026-01-01T00:00:00.000Z', interfaces: [] }
    const reader = { readStatus: vi.fn(async () => status) }
    const response = responseHarness()

    handleAgentRequest({ method: 'GET', url: '/v1/status' }, response, reader)
    await vi.waitFor(() => expect(response.statusCode).toBe(200))

    expect(JSON.parse(response.body)).toEqual(status)
    expect(response.headers['Cache-Control']).toBe('no-store')
    expect(reader.readStatus).toHaveBeenCalledOnce()
  })

  it.each([
    ['POST', '/v1/status', 405],
    ['GET', '/v1/status?raw=1', 404],
    ['GET', '/v1/unknown', 404],
  ])('rejects unsupported request %s %s', (method, url, expectedStatus) => {
    const reader = { readStatus: vi.fn() }
    const response = responseHarness()
    handleAgentRequest({ method, url }, response, reader)

    expect(response.statusCode).toBe(expectedStatus)
    expect(reader.readStatus).not.toHaveBeenCalled()
    expect(JSON.parse(response.body)).toEqual({ error: 'Endpoint indisponible.' })
  })

  it('does not expose provider errors', async () => {
    const reader = { readStatus: vi.fn(async () => { throw new Error('private dbus detail') }) }
    const response = responseHarness()
    handleAgentRequest({ method: 'GET', url: '/v1/status' }, response, reader)

    await vi.waitFor(() => expect(response.statusCode).toBe(503))
    expect(response.body).not.toContain('private dbus detail')
  })

  it('rejects request bodies before querying NetworkManager', () => {
    const reader = { readStatus: vi.fn() }
    const response = responseHarness()
    handleAgentRequest({ method: 'GET', url: '/v1/status', headers: { 'content-length': '10' } }, response, reader)

    expect(response.statusCode).toBe(400)
    expect(reader.readStatus).not.toHaveBeenCalled()
  })

  it('rejects chunked bodies before querying NetworkManager', () => {
    const reader = { readStatus: vi.fn() }
    const response = responseHarness()
    handleAgentRequest({ method: 'GET', url: '/v1/status', headers: { 'transfer-encoding': 'chunked' } }, response, reader)
    expect(response.statusCode).toBe(400)
    expect(reader.readStatus).not.toHaveBeenCalled()
  })


  it('serves only the sanitized Wi-Fi scan result for one validated interface', async () => {
    const scan = { apiVersion: 1 as const, interface: 'wlan0', observedAt: '2026-01-01T00:00:00.000Z', accessPoints: [] }
    const reader = { readStatus: vi.fn(), scanWifi: vi.fn(async () => scan) }
    const response = responseHarness()
    handleAgentRequest({ method: 'GET', url: '/v1/wifi/scan?interface=wlan0' }, response, reader, true)
    await vi.waitFor(() => expect(response.statusCode).toBe(200))
    expect(JSON.parse(response.body)).toEqual(scan)
    expect(reader.scanWifi).toHaveBeenCalledWith('wlan0')
  })

  it.each([
    '/v1/wifi/scan?interface=wlan0&interface=wlan1',
    '/v1/wifi/scan?interface=wlan0&raw=1',
    '/v1/wifi/scan?interface=../../etc/passwd',
  ])('rejects malformed Wi-Fi scan requests: %s', (url) => {
    const reader = { readStatus: vi.fn(), scanWifi: vi.fn() }
    const response = responseHarness()
    handleAgentRequest({ method: 'GET', url }, response, reader, true)
    expect(response.statusCode).toBe(url.includes('../../') ? 400 : 404)
    expect(reader.scanWifi).not.toHaveBeenCalled()
  })


  it('keeps Wi-Fi scanning disabled unless explicitly enabled', () => {
    const reader = { readStatus: vi.fn(), scanWifi: vi.fn() }
    const response = responseHarness()
    handleAgentRequest({ method: 'GET', url: '/v1/wifi/scan?interface=wlan0' }, response, reader)
    expect(response.statusCode).toBe(404)
    expect(reader.scanWifi).not.toHaveBeenCalled()
  })

  it('maps agent scan cooldown to HTTP 429 without exposing provider details', async () => {
    const reader = { readStatus: vi.fn(), scanWifi: vi.fn(async () => { throw new Error('scan-rate-limited') }) }
    const response = responseHarness()
    handleAgentRequest({ method: 'GET', url: '/v1/wifi/scan?interface=wlan0' }, response, reader, true)
    await vi.waitFor(() => expect(response.statusCode).toBe(429))
    expect(response.body).not.toContain('scan-rate-limited')
  })

  it.skipIf(process.platform !== 'linux')('creates the socket with the documented group read/write mode and serves over UDS', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'proxos-agent-'))
    const socketPath = join(directory, `agent-${randomUUID()}.sock`)
    const reader = { readStatus: vi.fn(async () => ({ apiVersion: 1 as const, available: false, partial: false, reason: 'unsupported-platform' as const, observedAt: '2026-01-01T00:00:00.000Z', interfaces: [] })) }
    const server = await startAgentServer(socketPath, reader as never)
    try {
      expect((await stat(socketPath)).mode & 0o777).toBe(0o660)
      const malformedResponse = await new Promise<string>((resolve, reject) => {
        const socket = netConnect(socketPath)
        let response = ''
        socket.setTimeout(2_000, () => reject(new Error('Malformed request test timed out.')))
        socket.on('connect', () => socket.write('GET /v1/status HTTP/1.1\r\nHost: local\r\nContent-Length: nope\r\n\r\n'))
        socket.on('data', (chunk) => { response += chunk.toString('utf8') })
        socket.on('end', () => resolve(response))
        socket.on('error', reject)
      })
      expect(malformedResponse).toContain('400 Bad Request')
      expect(reader.readStatus).not.toHaveBeenCalled()

      const result = await new Promise<{ statusCode?: number; body: string }>((resolve, reject) => {
        const request = httpRequest({ socketPath, path: '/v1/status', method: 'GET' }, (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk) => { body += chunk })
          response.on('end', () => resolve({ statusCode: response.statusCode, body }))
        })
        request.on('error', reject)
        request.end()
      })
      expect(result.statusCode).toBe(200)
      expect(JSON.parse(result.body)).toMatchObject({ available: false })
      expect(reader.readStatus).toHaveBeenCalledOnce()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    }
  })
})
