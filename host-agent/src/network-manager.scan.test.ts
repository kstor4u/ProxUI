import { describe, expect, it, vi } from 'vitest'
import { NetworkManagerReader, type ReadOnlyBus } from './network-manager.js'

const devicePath = '/org/freedesktop/NetworkManager/Devices/1'
const accessPointPath = '/org/freedesktop/NetworkManager/AccessPoint/1'

function scanBus(lastScanValues = [0, 1]) {
  let lastScanIndex = 0
  const accessPoint = {
    Ssid: Buffer.from('Lab-WiFi'), HwAddress: 'aa:bb:cc:dd:ee:ff',
    Strength: 82, Frequency: 5180, Flags: 1, WpaFlags: 0, RsnFlags: 0,
  }
  const wireless = {
    $readProp: vi.fn(async (name: string) => name === 'LastScan' ? lastScanValues[Math.min(lastScanIndex++, lastScanValues.length - 1)] : undefined),
    RequestScan: vi.fn(async () => undefined),
    GetAllAccessPoints: vi.fn(async () => [accessPointPath]),
  }
  const device = { $readProp: vi.fn(async (name: string) => name === 'Interface' ? 'wlan0' : name === 'DeviceType' ? 2 : undefined) }
  const manager = { GetDevices: vi.fn(async () => [devicePath]) }
  const bus = {
    connection: { on: vi.fn() },
    getInterface: vi.fn(async (_service: string, path: string, iface: string) => {
      if (path === '/org/freedesktop/NetworkManager') return manager
      if (path === devicePath && iface === 'org.freedesktop.NetworkManager.Device') return device
      if (path === devicePath && iface === 'org.freedesktop.NetworkManager.Device.Wireless') return wireless
      if (path === accessPointPath) return { $readProp: vi.fn(async (name: string) => accessPoint[name as keyof typeof accessPoint]) }
      throw new Error('unexpected D-Bus object')
    }),
    close: vi.fn(async () => undefined),
  }
  return { bus, wireless }
}

describe('NetworkManager Wi-Fi scan', () => {
  it('rejects invalid interface names before opening D-Bus', async () => {
    const { bus } = scanBus()
    const reader = new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux')
    await expect(reader.scanWifi('../../etc/passwd')).rejects.toThrow('invalid-interface')
    expect(bus.getInterface).not.toHaveBeenCalled()
  })

  it('scans only the selected Wi-Fi device and returns sanitized access-point fields', async () => {
    const { bus, wireless } = scanBus()
    const reader = new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux')
    const result = await reader.scanWifi('wlan0')
    expect(wireless.RequestScan).toHaveBeenCalledWith({})
    expect(result).toMatchObject({
      apiVersion: 1, interface: 'wlan0',
      accessPoints: [{ ssid: 'Lab-WiFi', bssid: 'AA:BB:CC:DD:EE:FF', strength: 82, frequency: 5180, security: 'secured' }],
    })
    expect(JSON.stringify(result)).not.toMatch(/password|secret|profile|credential/i)
    expect(bus.close).toHaveBeenCalledOnce()
  })

  it('enforces a per-interface scan cooldown', async () => {
    const { bus } = scanBus([0, 1])
    const now = vi.fn(() => new Date('2026-01-01T00:00:00.000Z'))
    const reader = new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux', now)
    await reader.scanWifi('wlan0')
    await expect(reader.scanWifi('wlan0')).rejects.toThrow('scan-rate-limited')
    expect(bus.getInterface).toHaveBeenCalledTimes(4)
  })

  it('coalesces concurrent scans for the same interface into one NetworkManager request', async () => {
    const { bus, wireless } = scanBus([0, 1])
    const reader = new NetworkManagerReader(() => bus as unknown as ReadOnlyBus, 'linux')
    const [first, second] = await Promise.all([reader.scanWifi('wlan0'), reader.scanWifi('wlan0')])
    expect(first).toEqual(second)
    expect(wireless.RequestScan).toHaveBeenCalledOnce()
    expect(bus.close).toHaveBeenCalledOnce()
  })

})
