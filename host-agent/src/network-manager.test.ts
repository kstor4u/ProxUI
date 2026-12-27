import { describe, expect, it, vi } from 'vitest'
import { boundStatusResponse, NetworkManagerReader, type HostNetworkStatus, type ReadOnlyBus } from './network-manager.js'

function fakeBus(options: { manager?: Record<string, unknown>; paths?: string[]; devices?: Record<string, Record<string, unknown>>; addressConfigs?: Record<string, Record<string, unknown>> } = {}) {
  const manager = options.manager ?? { Version: '1.46.0', State: 70, Connectivity: 4 }
  const paths = options.paths ?? []
  const propertyReads: string[] = []
  const methods: string[] = []
  const bus = {
    connection: { on: vi.fn() },
    getInterface: vi.fn(async (_service: string, path: string, iface: string) => {
      if (path === '/org/freedesktop/NetworkManager' && iface === 'org.freedesktop.NetworkManager') {
        return { GetDevices: async () => { methods.push('GetDevices'); return paths }, $readAllProps: async () => manager, $readProp: async (name: string) => { propertyReads.push(name); return manager[name] } }
      }
      const values = options.devices?.[path] ?? options.addressConfigs?.[path]
      if (!values) throw new Error('not found')
      return {
        $readAllProps: async () => values,
        $readProp: async (name: string) => { propertyReads.push(name); return values[name] },
      }
    }),
    close: vi.fn(async () => undefined),
  }
  return { bus: bus as unknown as ReadOnlyBus, propertyReads, methods }
}

describe('NetworkManagerReader', () => {

  it('reports only an aggregate VPN tunnel state and never reads profile secrets', async () => {
    const activePath = '/org/freedesktop/NetworkManager/ActiveConnection/1'
    const reads: string[] = []
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async (_service: string, objectPath: string, iface: string) => {
        if (objectPath === '/org/freedesktop/NetworkManager' && iface === 'org.freedesktop.NetworkManager') {
          return { $readProp: async (name: string) => { reads.push(name); return name === 'ActiveConnections' ? [activePath] : undefined } }
        }
        if (objectPath === activePath && iface === 'org.freedesktop.NetworkManager.Connection.Active') {
          return { $readProp: async (name: string) => { reads.push(name); return name === 'Vpn' ? true : name === 'State' ? 2 : undefined } }
        }
        throw new Error('unexpected D-Bus object')
      }),
      close: vi.fn(async () => undefined),
    }
    const result = await new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux', () => new Date('2026-01-01T00:00:00Z')).readVpnStatus()
    expect(result).toEqual({ apiVersion: 1, observedAt: '2026-01-01T00:00:00.000Z', state: 'connected', activeTunnels: 1 })
    expect(reads).toEqual(['ActiveConnections', 'Vpn', 'State'])
    expect(reads).not.toContain('Connection')
    expect(JSON.stringify(result)).not.toMatch(/secret|private|profile|credential/i)
    expect(bus.close).toHaveBeenCalledOnce()
  })




  it('rejects VPN status on unsupported platforms without opening D-Bus', async () => {
    const busFactory = vi.fn(() => fakeBus().bus)
    await expect(new NetworkManagerReader(busFactory, 'win32').readVpnStatus()).rejects.toThrow('unsupported-platform')
    expect(busFactory).not.toHaveBeenCalled()
  })

  it('rejects an oversized active-connection list and closes D-Bus', async () => {
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async () => ({ $readProp: async () => new Array(129).fill('/org/freedesktop/NetworkManager/ActiveConnection/1') })),
      close: vi.fn(async () => undefined),
    }
    await expect(new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux').readVpnStatus()).rejects.toThrow('invalid-active-connection-list')
    expect(bus.close).toHaveBeenCalledOnce()
  })

  it('closes a stalled D-Bus connection when VPN status exceeds its deadline', async () => {
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(() => new Promise(() => undefined)),
      close: vi.fn(async () => undefined),
    }
    await expect(new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux', () => new Date(), 10).readVpnStatus()).rejects.toThrow('vpn-status-timeout')
    expect(bus.close).toHaveBeenCalledOnce()
  })

  it('does not report VPN disconnected when an active connection cannot be inspected', async () => {
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async (_service: string, objectPath: string) => {
        if (objectPath === '/org/freedesktop/NetworkManager') {
          return { $readProp: async () => ['/org/freedesktop/NetworkManager/ActiveConnection/1'] }
        }
        throw new Error('stale active connection')
      }),
      close: vi.fn(async () => undefined),
    }
    const result = await new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux').readVpnStatus()
    expect(result).toMatchObject({ state: 'unknown', activeTunnels: 0 })
  })


  it.each([
    [1, 'connecting', 1],
    [3, 'disconnecting', 0],
  ] as const)('maps NetworkManager VPN state %i to %s', async (connectionState, expectedState, expectedCount) => {
    const activePath = '/org/freedesktop/NetworkManager/ActiveConnection/2'
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async (_service: string, objectPath: string) => {
        if (objectPath === '/org/freedesktop/NetworkManager') {
          return { $readProp: async () => [activePath] }
        }
        return { $readProp: async (name: string) => name === 'Vpn' ? true : connectionState }
      }),
      close: vi.fn(async () => undefined),
    }
    const result = await new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux').readVpnStatus()
    expect(result).toMatchObject({ state: expectedState, activeTunnels: expectedCount })
  })

  it.each([0, 99])('reports an unknown VPN state (%i) as incomplete instead of disconnected', async (connectionState) => {
    const activePath = '/org/freedesktop/NetworkManager/ActiveConnection/3'
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async (_service: string, objectPath: string) => {
        if (objectPath === '/org/freedesktop/NetworkManager') {
          return { $readProp: async () => [activePath] }
        }
        return { $readProp: async (name: string) => name === 'Vpn' ? true : connectionState }
      }),
      close: vi.fn(async () => undefined),
    }
    const result = await new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux').readVpnStatus()
    expect(result).toMatchObject({ state: 'unknown', activeTunnels: 0 })
    expect(bus.close).toHaveBeenCalledOnce()
  })

  it('reports disconnected when NetworkManager has no active VPN tunnel', async () => {
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async () => ({ $readProp: async () => [] })),
      close: vi.fn(async () => undefined),
    }
    const result = await new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux').readVpnStatus()
    expect(result).toMatchObject({ state: 'disconnected', activeTunnels: 0 })
    expect(bus.close).toHaveBeenCalledOnce()
  })

  it('reports a sanitized read-only snapshot and valid IP addresses', async () => {
    const { bus, propertyReads, methods } = fakeBus({
      paths: ['/org/freedesktop/NetworkManager/Devices/1'],
      devices: {
        '/org/freedesktop/NetworkManager/Devices/1': {
          Interface: 'wlan0', DeviceType: 2, State: 100,
          Ip4Config: '/org/freedesktop/NetworkManager/IP4Config/1',
          Ip6Config: '/', Ssid: 'must-not-be-returned', Secret: 'must-not-be-returned',
        },
      },
      addressConfigs: {
        '/org/freedesktop/NetworkManager/IP4Config/1': {
          AddressData: [{ address: '192.0.2.10' }],
        },
      },
    })
    const reader = new NetworkManagerReader(() => bus, 'linux', () => new Date('2026-01-01T00:00:00Z'))

    const status = await reader.readStatus()

    expect(status).toEqual({
      apiVersion: 1, available: true, partial: false, observedAt: '2026-01-01T00:00:00.000Z',
      networkManager: { version: '1.46.0', state: 'connected-global', connectivity: 'full' },
      interfaces: [{ name: 'wlan0', kind: 'wifi', state: 'activated', addresses: ['192.0.2.10'] }],
    })
    expect(JSON.stringify(status)).not.toContain('must-not-be-returned')
    expect(propertyReads).not.toContain('Secret')
    expect(propertyReads).not.toContain('Ssid')
    expect(new Set(propertyReads)).toEqual(new Set([
      'Version', 'State', 'Connectivity', 'Interface', 'DeviceType', 'Ip4Config', 'Ip6Config', 'AddressData',
    ]))
    expect(methods).toEqual(['GetDevices'])
    expect(bus.close).toHaveBeenCalledOnce()
  })

  it('returns an unavailable result on unsupported platforms without opening D-Bus', async () => {
    const busFactory = vi.fn(() => fakeBus().bus)
    const status = await new NetworkManagerReader(busFactory, 'win32').readStatus()
    expect(status).toMatchObject({ available: false, partial: false, reason: 'unsupported-platform', interfaces: [] })
    expect(busFactory).not.toHaveBeenCalled()
  })

  it('returns a generic unavailable state when NetworkManager cannot be reached', async () => {
    const bus = fakeBus().bus
    bus.getInterface = vi.fn(async () => { throw new Error('private D-Bus detail') }) as typeof bus.getInterface
    const status = await new NetworkManagerReader(() => bus, 'linux').readStatus()
    expect(status).toMatchObject({ available: false, reason: 'network-manager-unavailable', interfaces: [] })
    expect(JSON.stringify(status)).not.toContain('private D-Bus detail')
    expect(bus.close).toHaveBeenCalledOnce()
  })

  it('validates every returned text field and rejects overlong object paths', async () => {
    const { bus } = fakeBus({
      manager: { Version: '1.46.0\nInjected: value', State: 999, Connectivity: -1 },
      paths: [`/${'x'.repeat(300)}`],
    })
    const status = await new NetworkManagerReader(() => bus, 'linux').readStatus()
    expect(status).toMatchObject({
      available: true, partial: true,
      networkManager: { version: null, state: 'unknown', connectivity: 'unknown' },
      interfaces: [],
    })
  })

  it('skips malformed interface names and treats malformed lists as unavailable', async () => {
    const { bus } = fakeBus({
      paths: ['/org/freedesktop/NetworkManager/Devices/1', 'invalid/path'],
      devices: {
        '/org/freedesktop/NetworkManager/Devices/1': { Interface: '../../etc/passwd', DeviceType: 1, State: 100 },
      },
    })
    const status = await new NetworkManagerReader(() => bus, 'linux').readStatus()
    expect(status).toMatchObject({ available: true, interfaces: [] })

    const badBus = fakeBus({ paths: new Array(129).fill('/org/freedesktop/NetworkManager/Devices/1') }).bus
    expect(await new NetworkManagerReader(() => badBus, 'linux').readStatus()).toMatchObject({ available: false, reason: 'network-manager-unavailable' })
  })

  it('marks malformed address data as partial without returning it', async () => {
    const { bus } = fakeBus({
      paths: ['/org/freedesktop/NetworkManager/Devices/1'],
      devices: {
        '/org/freedesktop/NetworkManager/Devices/1': { Interface: 'eth0', DeviceType: 1, State: 100, Ip4Config: '/org/freedesktop/NetworkManager/IP4Config/1' },
      },
      addressConfigs: { '/org/freedesktop/NetworkManager/IP4Config/1': { AddressData: [{ address: 'bad-value' }] } },
    })

    const status = await new NetworkManagerReader(() => bus, 'linux').readStatus()

    expect(status).toMatchObject({ available: true, partial: true, interfaces: [{ name: 'eth0', addresses: [] }] })
  })

  it('closes a stalled D-Bus connection when the whole snapshot deadline expires', async () => {
    const { bus } = fakeBus()
    bus.getInterface = vi.fn(() => new Promise(() => undefined)) as typeof bus.getInterface
    const status = await new NetworkManagerReader(() => bus, 'linux', () => new Date('2026-01-01T00:00:00Z'), 10).readStatus()
    expect(status).toMatchObject({ available: false, reason: 'network-manager-unavailable', interfaces: [] })
    expect(bus.close).toHaveBeenCalledOnce()
  })

  it('bounds the serialized response size and marks truncated results partial', () => {
    const status: HostNetworkStatus = {
      apiVersion: 1, available: true, partial: false, observedAt: '2026-01-01T00:00:00.000Z',
      networkManager: { version: '1.46.0', state: 'connected-global', connectivity: 'full' },
      interfaces: Array.from({ length: 128 }, (_, index) => ({
        name: `interface${index}`, kind: 'ethernet', state: 'activated',
        addresses: Array.from({ length: 32 }, (_unused, addressIndex) => `2001:db8:${index.toString(16)}::${addressIndex.toString(16)}`),
      })),
    }
    const bounded = boundStatusResponse(status)
    expect(Buffer.byteLength(JSON.stringify(bounded), 'utf8')).toBeLessThanOrEqual(48 * 1024)
    expect(bounded.partial).toBe(true)
    expect(status.interfaces[0]?.addresses).toHaveLength(32)
  })
})
