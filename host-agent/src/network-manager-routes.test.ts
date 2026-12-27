import { describe, expect, it, vi } from 'vitest'
import { NetworkManagerRouteReader, parseProtectedRouteProperties, type RouteReadBus } from './network-manager-routes.js'

describe('NetworkManager protected route discovery', () => {
  it('parses connected subnets, explicit routes and gateway host routes', () => {
    const parsed = parseProtectedRouteProperties(
      [{ address: '192.0.2.10', prefix: 24 }],
      [{ dest: '198.51.100.0', prefix: 24, 'next-hop': '192.0.2.1', metric: 100 }, { dest: '0.0.0.0', prefix: 0, 'next-hop': '192.0.2.1' }],
      '192.0.2.1',
    )
    expect(parsed).toEqual({
      routes: ['192.0.2.10/24', '198.51.100.0/24', '192.0.2.1/32'],
      partial: false,
    })
  })

  it('supports IPv6 routes and IPv6 gateways', () => {
    const parsed = parseProtectedRouteProperties(
      [{ address: '2001:db8:1::10', prefix: 64 }],
      [{ dest: '2001:db8:2::', prefix: 64, 'next-hop': '2001:db8:1::1' }],
      '2001:db8:1::1',
    )
    expect(parsed.routes).toEqual(['2001:db8:1::10/64', '2001:db8:2::/64', '2001:db8:1::1/128'])
    expect(parsed.partial).toBe(false)
  })

  it('fails partial on malformed entries and bounds oversized data', () => {
    const parsed = parseProtectedRouteProperties(
      [{ address: 'not-an-ip', prefix: 24 }, { address: '192.0.2.2', prefix: 33 }],
      [{ dest: '198.51.100.0', prefix: 24 }, { dest: 'bad', prefix: 8 }],
      'bad-gateway',
    )
    expect(parsed.routes).toEqual(['198.51.100.0/24'])
    expect(parsed.partial).toBe(true)
    expect(parseProtectedRouteProperties(new Array(33).fill({ address: '192.0.2.1', prefix: 24 }), [], null).partial).toBe(true)
    expect(parseProtectedRouteProperties([], [], null).partial).toBe(true)
  })

  it('collects only active devices and closes the D-Bus connection', async () => {
    const managerPath = '/org/freedesktop/NetworkManager'
    const devicePath = `${managerPath}/Devices/1`
    const configPath = `${managerPath}/IP4Config/1`
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async (_service: string, path: string, iface: string) => {
        if (path === managerPath && iface === 'org.freedesktop.NetworkManager') {
          return { GetDevices: async () => [devicePath] }
        }
        if (path === devicePath) return {
          $readProp: async (name: string) => name === 'State' ? 100 : name === 'Ip4Config' ? configPath : '/',
        }
        if (path === configPath) return {
          $readProp: async (name: string) => name === 'AddressData'
            ? [{ address: '10.10.10.2', prefix: 24 }]
            : name === 'RouteData' ? [{ dest: '203.0.113.8', prefix: 32, 'next-hop': '10.10.10.1' }] : '10.10.10.1',
        }
        throw new Error('unexpected object')
      }),
      close: vi.fn(async () => undefined),
    }
    const result = await new NetworkManagerRouteReader(
      () => bus as unknown as RouteReadBus, 'linux', () => new Date('2026-01-01T00:00:00Z'),
    ).readProtectedRoutes()
    expect(result).toEqual({
      apiVersion: 1, available: true, partial: false, observedAt: '2026-01-01T00:00:00.000Z',
      protectedRoutes: ['10.10.10.2/24', '203.0.113.8/32', '10.10.10.1/32'],
    })
    expect(bus.close).toHaveBeenCalledOnce()
  })

  it('does not expose routes from disconnected devices', async () => {
    const managerPath = '/org/freedesktop/NetworkManager'
    const devicePath = `${managerPath}/Devices/1`
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async (_service: string, path: string) => path === managerPath
        ? { GetDevices: async () => [devicePath] }
        : { $readProp: async (name: string) => name === 'State' ? 30 : '/' }),
      close: vi.fn(async () => undefined),
    }
    const result = await new NetworkManagerRouteReader(() => bus as unknown as RouteReadBus).readProtectedRoutes()
    expect(result).toMatchObject({ available: true, partial: false, protectedRoutes: [] })
  })

  it('marks an active device with no readable IP configuration as partial', async () => {
    const managerPath = '/org/freedesktop/NetworkManager'
    const devicePath = `${managerPath}/Devices/1`
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async (_service: string, path: string) => path === managerPath
        ? { GetDevices: async () => [devicePath] }
        : { $readProp: async (name: string) => name === 'State' ? 100 : '/' }),
      close: vi.fn(async () => undefined),
    }
    const result = await new NetworkManagerRouteReader(() => bus as unknown as RouteReadBus).readProtectedRoutes()
    expect(result).toMatchObject({ available: true, partial: true, protectedRoutes: [] })
  })

  it('fails closed when NetworkManager is unavailable or the read times out', async () => {
    const failedBus = {
      connection: { on: vi.fn() }, getInterface: vi.fn(async () => { throw new Error('private D-Bus detail') }),
      close: vi.fn(async () => undefined),
    }
    const unavailable = await new NetworkManagerRouteReader(() => failedBus as unknown as RouteReadBus).readProtectedRoutes()
    expect(unavailable).toMatchObject({ available: false, protectedRoutes: [] })
    expect(JSON.stringify(unavailable)).not.toContain('private D-Bus detail')

    const stalledBus = {
      connection: { on: vi.fn() }, getInterface: vi.fn(() => new Promise(() => undefined)),
      close: vi.fn(async () => undefined),
    }
    const timedOut = await new NetworkManagerRouteReader(() => stalledBus as unknown as RouteReadBus, 'linux', () => new Date(), 10).readProtectedRoutes()
    expect(timedOut).toMatchObject({ available: false, protectedRoutes: [] })
    expect(stalledBus.close).toHaveBeenCalledOnce()
  })

  it('returns an unavailable snapshot when the D-Bus client cannot be created', async () => {
    const result = await new NetworkManagerRouteReader(() => { throw new Error('D-Bus unavailable') }).readProtectedRoutes()
    expect(result).toMatchObject({ available: false, partial: false, protectedRoutes: [] })
  })

  it('does not open D-Bus on unsupported platforms', async () => {
    const factory = vi.fn()
    const result = await new NetworkManagerRouteReader(factory, 'win32').readProtectedRoutes()
    expect(result).toMatchObject({ available: false, protectedRoutes: [] })
    expect(factory).not.toHaveBeenCalled()
  })
})
