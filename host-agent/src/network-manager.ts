import dbus, { type DBusInterface } from 'dbus-native'
import { isIPv4, isIPv6 } from 'node:net'

const SERVICE = 'org.freedesktop.NetworkManager'
const ROOT_PATH = '/org/freedesktop/NetworkManager'
const DEVICE_IFACE = 'org.freedesktop.NetworkManager.Device'
const IP4_IFACE = 'org.freedesktop.NetworkManager.IP4Config'
const IP6_IFACE = 'org.freedesktop.NetworkManager.IP6Config'
const MAX_SNAPSHOT_BYTES = 48 * 1024
const MAX_READ_DURATION_MS = 5_000
const WIFI_SCAN_COOLDOWN_MS = 30_000
const WIFI_SCAN_TIMEOUT_MS = 12_000
const WIFI_ACCESS_POINT_IFACE = 'org.freedesktop.NetworkManager.AccessPoint'
const WIFI_DEVICE_IFACE = 'org.freedesktop.NetworkManager.Device.Wireless'

export type HostNetworkState = 'unknown' | 'asleep' | 'disconnected' | 'connecting' | 'connected-local' | 'connected-site' | 'connected-global'
export type HostConnectivity = 'unknown' | 'none' | 'portal' | 'limited' | 'full'
export type HostDeviceState = 'unknown' | 'unmanaged' | 'unavailable' | 'disconnected' | 'prepare' | 'config' | 'ip-config' | 'ip-check' | 'secondaries' | 'activated' | 'deactivating' | 'failed'

export interface HostNetworkInterface {
  name: string
  kind: 'ethernet' | 'wifi' | 'other'
  state: HostDeviceState
  addresses: string[]
}

export interface HostWifiAccessPoint {
  ssid: string
  bssid: string
  strength: number
  frequency: number
  security: 'open' | 'secured'
}
export interface HostVpnStatus {
  apiVersion: 1
  observedAt: string
  state: 'connected' | 'connecting' | 'disconnecting' | 'disconnected' | 'unknown'
  activeTunnels: number
}
export interface HostWifiScan {
  apiVersion: 1
  interface: string
  observedAt: string
  accessPoints: HostWifiAccessPoint[]
}
export interface HostNetworkStatus {
  apiVersion: 1
  available: boolean
  partial: boolean
  reason?: 'unsupported-platform' | 'network-manager-unavailable'
  observedAt: string
  networkManager?: { version: string | null; state: HostNetworkState; connectivity: HostConnectivity }
  interfaces: HostNetworkInterface[]
}

interface NetworkManagerRoot extends DBusInterface {
  GetDevices(): Promise<string[]>
}
interface ActiveConnection extends ReadableProperties {}
interface WirelessDevice extends DBusInterface {
  RequestScan(options: Record<string, unknown>): Promise<void>
  GetAllAccessPoints(): Promise<string[]>
}

interface ReadableProperties {
  $readAllProps(): PromiseLike<Record<string, unknown>>
  $readProp(name: string): PromiseLike<unknown>
}

export interface ReadOnlyBus {
  connection: { on(event: string, listener: (...args: unknown[]) => void): unknown }
  getInterface<T = DBusInterface>(service: string, path: string, interfaceName: string): PromiseLike<T & DBusInterface>
  close(): PromiseLike<void>
}

export type BusFactory = () => ReadOnlyBus

const objectPathPattern = /^\/(?:[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*)?$/
const interfaceNamePattern = /^[A-Za-z0-9_.:-]{1,64}$/

const stateNames: Record<number, HostNetworkState> = {
  10: 'asleep', 20: 'disconnected', 30: 'disconnected', 40: 'connecting', 50: 'connected-local', 60: 'connected-site', 70: 'connected-global',
}
const connectivityNames: Record<number, HostConnectivity> = { 0: 'unknown', 1: 'none', 2: 'portal', 3: 'limited', 4: 'full' }
const deviceStateNames: Record<number, HostDeviceState> = {
  10: 'unmanaged', 20: 'unavailable', 30: 'disconnected', 40: 'prepare', 50: 'config', 60: 'ip-config', 70: 'ip-check', 80: 'secondaries', 100: 'activated', 110: 'deactivating', 120: 'failed',
}

function finiteEnum<T extends string>(value: unknown, names: Record<number, T>): T {
  return typeof value === 'number' && Number.isInteger(value) ? names[value] ?? 'unknown' as T : 'unknown' as T
}

function safeText(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(value) ? value : null
}

function interfaceKind(value: unknown): HostNetworkInterface['kind'] {
  if (value === 1) return 'ethernet'
  if (value === 2) return 'wifi'
  return 'other'
}

function createSystemBus(): ReadOnlyBus {
  return dbus.createClient({ socket: '/run/dbus/system_bus_socket', timeout: 1_500, maxMessageSize: 64 * 1024 }) as unknown as ReadOnlyBus
}

function objectPath(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 256 && objectPathPattern.test(value) ? value : null
}

export function boundStatusResponse(status: HostNetworkStatus): HostNetworkStatus {
  const bounded: HostNetworkStatus = {
    ...status,
    networkManager: status.networkManager ? { ...status.networkManager } : undefined,
    interfaces: status.interfaces.map((item) => ({ ...item, addresses: [...item.addresses] })),
  }
  while (Buffer.byteLength(JSON.stringify(bounded), 'utf8') > MAX_SNAPSHOT_BYTES) {
    const withAddresses = [...bounded.interfaces].reverse().find((item) => item.addresses.length > 0)
    if (withAddresses) withAddresses.addresses.pop()
    else if (bounded.interfaces.length > 0) bounded.interfaces.pop()
    else break
    bounded.partial = true
  }
  return bounded
}

async function readAddresses(bus: ReadOnlyBus, ipv4Path: unknown, ipv6Path: unknown): Promise<{ addresses: string[]; partial: boolean }> {
  const addresses: string[] = []
  let partial = false
  for (const [property, iface, valid] of [
    [ipv4Path, IP4_IFACE, isIPv4],
    [ipv6Path, IP6_IFACE, isIPv6],
  ] as const) {
    const path = objectPath(property)
    if (property === undefined || property === null || property === '/') continue
    if (!path) { partial = true; continue }
    if (path === '/') continue
    try {
      const config = await bus.getInterface<ReadableProperties>(SERVICE, path, iface)
      const entries = dbus.toPlain<unknown>(await config.$readProp('AddressData'))
      if (!Array.isArray(entries)) { partial = true; continue }
      if (entries.length > 16) partial = true
      for (const entry of entries.slice(0, 16)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { partial = true; continue }
        const address = safeText((entry as Record<string, unknown>).address, 64)
        if (address && valid(address) && !addresses.includes(address)) addresses.push(address)
        else partial = true
      }
    } catch {
      // Address details are optional; device state remains useful on older or partial NetworkManager implementations.
      partial = true
    }
  }
  return { addresses, partial }
}

export class NetworkManagerReader {
  private readonly wifiScanStartedAt = new Map<string, number>()
  private readonly wifiScansInFlight = new Map<string, Promise<HostWifiScan>>()

  constructor(
    private readonly busFactory: BusFactory = createSystemBus,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly now: () => Date = () => new Date(),
    private readonly readTimeoutMs = MAX_READ_DURATION_MS,
  ) {}

  async readVpnStatus(): Promise<HostVpnStatus> {
    if (this.platform !== 'linux') throw new Error('unsupported-platform')
    const bus = this.busFactory()
    bus.connection.on('error', () => undefined)
    let timer: NodeJS.Timeout | undefined
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      try { await bus.close() } catch { /* D-Bus teardown is best effort. */ }
    }
    const read = async (): Promise<HostVpnStatus> => {
      const manager = await bus.getInterface<ReadableProperties>(SERVICE, ROOT_PATH, SERVICE)
      const activeValue = await manager.$readProp('ActiveConnections')
      const paths = dbus.toPlain<unknown>(activeValue)
      if (!Array.isArray(paths) || paths.length > 128) throw new Error('invalid-active-connection-list')
      let activeTunnels = 0
      let partial = false
      let connecting = false
      let disconnecting = false
      for (const path of paths) {
        if (typeof path !== 'string' || !objectPath(path) || path === '/') { partial = true; continue }
        try {
          const connection = await bus.getInterface<ActiveConnection>(SERVICE, path, 'org.freedesktop.NetworkManager.Connection.Active')
          const [vpnValue, stateValue] = await Promise.all([connection.$readProp('Vpn'), connection.$readProp('State')])
          if (dbus.toPlain(vpnValue) !== true) continue
          const state = Number(dbus.toPlain(stateValue))
          if (state === 1 || state === 2) activeTunnels += 1
          if (state === 1) connecting = true
          if (state === 3) disconnecting = true
          if (state !== 1 && state !== 2 && state !== 3) partial = true
        } catch { partial = true /* Do not claim a complete disconnected state when an object is unreadable. */ }
      }
      const state = activeTunnels > 0 ? (connecting ? 'connecting' : partial ? 'unknown' : 'connected')
        : disconnecting ? 'disconnecting' : partial ? 'unknown' : 'disconnected'
      return { apiVersion: 1, observedAt: this.now().toISOString(), state, activeTunnels }
    }
    try {
      return await Promise.race([
        read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            void close()
            reject(new Error('vpn-status-timeout'))
          }, this.readTimeoutMs)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
      await close()
    }
  }

  async scanWifi(interfaceName: string): Promise<HostWifiScan> {
    if (this.platform !== 'linux') throw new Error('unsupported-platform')
    if (!interfaceNamePattern.test(interfaceName) || interfaceName.length > 15) throw new Error('invalid-interface')
    const existing = this.wifiScansInFlight.get(interfaceName)
    if (existing) return existing
    const now = this.now().getTime()
    const previous = this.wifiScanStartedAt.get(interfaceName)
    if (previous !== undefined && now - previous < WIFI_SCAN_COOLDOWN_MS) throw new Error('scan-rate-limited')
    for (const [name, startedAt] of this.wifiScanStartedAt) {
      if (now - startedAt >= WIFI_SCAN_COOLDOWN_MS) this.wifiScanStartedAt.delete(name)
    }
    if (this.wifiScanStartedAt.size >= 128) throw new Error('scan-capacity-reached')
    this.wifiScanStartedAt.set(interfaceName, now)
    const scan = this.performWifiScan(interfaceName)
    this.wifiScansInFlight.set(interfaceName, scan)
    try { return await scan } finally { this.wifiScansInFlight.delete(interfaceName) }
  }

  private async performWifiScan(interfaceName: string): Promise<HostWifiScan> {
    const bus = this.busFactory()
    bus.connection.on('error', () => undefined)
    let timer: NodeJS.Timeout | undefined
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      try { await bus.close() } catch { /* D-Bus teardown is best effort. */ }
    }
    try {
      const manager = await bus.getInterface<NetworkManagerRoot & ReadableProperties>(SERVICE, ROOT_PATH, SERVICE)
      const paths = await manager.GetDevices()
      if (!Array.isArray(paths) || paths.length > 128) throw new Error('invalid-device-list')
      let wirelessPath: string | null = null
      for (const path of paths) {
        if (!objectPath(path) || path === '/') continue
        const device = await bus.getInterface<ReadableProperties>(SERVICE, path, DEVICE_IFACE)
        const [name, type] = await Promise.all([device.$readProp('Interface'), device.$readProp('DeviceType')])
        if (name === interfaceName && type === 2) { wirelessPath = path; break }
      }
      if (!wirelessPath) throw new Error('wifi-interface-not-found')
      const wireless = await bus.getInterface<WirelessDevice & ReadableProperties>(SERVICE, wirelessPath, WIFI_DEVICE_IFACE)
      const before = Number(dbus.toPlain(await wireless.$readProp('LastScan')))
      await wireless.RequestScan({})
      const deadline = Date.now() + WIFI_SCAN_TIMEOUT_MS
      let completed = false
      while (Date.now() < deadline) {
        await new Promise<void>((resolve) => { timer = setTimeout(resolve, 250) })
        const lastScan = Number(dbus.toPlain(await wireless.$readProp('LastScan')))
        if (Number.isFinite(lastScan) && lastScan > before) { completed = true; break }
      }
      if (!completed) throw new Error('wifi-scan-timeout')
      const apPaths = await wireless.GetAllAccessPoints()
      if (!Array.isArray(apPaths) || apPaths.length > 256) throw new Error('invalid-access-point-list')
      const accessPoints: HostWifiAccessPoint[] = []
      for (const path of apPaths) {
        if (!objectPath(path) || path === '/') continue
        try {
          const point = await bus.getInterface<ReadableProperties>(SERVICE, path, WIFI_ACCESS_POINT_IFACE)
          const [ssidValue, bssidValue, strengthValue, frequencyValue, flagsValue, wpaValue, rsnValue] = await Promise.all([
            point.$readProp('Ssid'), point.$readProp('HwAddress'), point.$readProp('Strength'),
            point.$readProp('Frequency'), point.$readProp('Flags'), point.$readProp('WpaFlags'), point.$readProp('RsnFlags'),
          ])
          const ssidBytes = dbus.toPlain<unknown>(ssidValue)
          const ssid = Buffer.isBuffer(ssidBytes) || ssidBytes instanceof Uint8Array
            ? Buffer.from(ssidBytes).toString('utf8').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 32)
            : ''
          const bssid = safeText(bssidValue, 17)
          const strength = Number(dbus.toPlain(strengthValue))
          const frequency = Number(dbus.toPlain(frequencyValue))
          const flags = [flagsValue, wpaValue, rsnValue].map((value) => Number(dbus.toPlain(value)))
          if (!bssid || !/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(bssid)
            || !Number.isInteger(strength) || strength < 0 || strength > 100
            || !Number.isInteger(frequency) || frequency < 2_000 || frequency > 70_000
            || flags.some((value) => !Number.isSafeInteger(value) || value < 0)) continue
          accessPoints.push({
            ssid: ssid || '(réseau masqué)', bssid: bssid.toUpperCase(), strength, frequency,
            security: flags.some((value) => value !== 0) ? 'secured' : 'open',
          })
        } catch { /* Ignore malformed or stale access points; never expose raw D-Bus properties. */ }
      }
      accessPoints.sort((a, b) => b.strength - a.strength || a.ssid.localeCompare(b.ssid))
      return { apiVersion: 1, interface: interfaceName, observedAt: this.now().toISOString(), accessPoints: accessPoints.slice(0, 64) }
    } finally {
      if (timer) clearTimeout(timer)
      await close()
    }
  }

  async readStatus(): Promise<HostNetworkStatus> {
    const observedAt = this.now().toISOString()
    if (this.platform !== 'linux') {
      return { apiVersion: 1, available: false, partial: false, reason: 'unsupported-platform', observedAt, interfaces: [] }
    }

    let bus: ReadOnlyBus | undefined
    let timer: NodeJS.Timeout | undefined
    let busClosed = false
    const closeBus = async () => {
      if (!bus || busClosed) return
      busClosed = true
      try { await bus.close() } catch { /* Closing an already disconnected D-Bus client is best effort. */ }
    }
    try {
      bus = this.busFactory()
      bus.connection.on('error', () => undefined)
      const read = this.readFromBus(bus, observedAt)
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          void closeBus()
          reject(new Error('NetworkManager read timed out.'))
        }, this.readTimeoutMs)
      })
      return await Promise.race([read, timeout])
    } catch {
      return { apiVersion: 1, available: false, partial: false, reason: 'network-manager-unavailable', observedAt, interfaces: [] }
    } finally {
      if (timer) clearTimeout(timer)
      await closeBus()
    }
  }

  private async readFromBus(bus: ReadOnlyBus, observedAt: string): Promise<HostNetworkStatus> {
    const manager = await bus.getInterface<NetworkManagerRoot & ReadableProperties>(SERVICE, ROOT_PATH, SERVICE)
    const [version, managerState, connectivity, paths] = await Promise.all([
      manager.$readProp('Version'), manager.$readProp('State'), manager.$readProp('Connectivity'), manager.GetDevices(),
    ])
    if (!Array.isArray(paths) || paths.length > 128) throw new Error('invalid-device-list')

    const interfaces: HostNetworkInterface[] = []
    let partial = false
    for (const path of paths) {
      if (!objectPath(path) || path === '/') { partial = true; continue }
      try {
        const device = await bus.getInterface<ReadableProperties>(SERVICE, path, DEVICE_IFACE)
        const [nameValue, deviceType, deviceState, ipv4Path, ipv6Path] = await Promise.all([
          device.$readProp('Interface'), device.$readProp('DeviceType'), device.$readProp('State'),
          device.$readProp('Ip4Config'), device.$readProp('Ip6Config'),
        ])
        const name = safeText(nameValue, 64)
        if (!name || !interfaceNamePattern.test(name)) { partial = true; continue }
        const addressResult = await readAddresses(bus, ipv4Path, ipv6Path)
        partial ||= addressResult.partial
        interfaces.push({
          name,
          kind: interfaceKind(deviceType),
          state: finiteEnum(deviceState, deviceStateNames),
          addresses: addressResult.addresses,
        })
      } catch {
        // Skip one stale device instead of failing the entire read-only snapshot.
        partial = true
      }
    }

    return boundStatusResponse({
      apiVersion: 1,
      available: true,
      partial,
      observedAt,
      networkManager: {
        version: safeText(version, 64),
        state: finiteEnum(managerState, stateNames),
        connectivity: finiteEnum(connectivity, connectivityNames),
      },
      interfaces: interfaces.slice(0, 128),
    })
  }
}
