import dbus, { type DBusInterface } from 'dbus-native'
import { isIP } from 'node:net'

const SERVICE = 'org.freedesktop.NetworkManager'
const ROOT_PATH = '/org/freedesktop/NetworkManager'
const DEVICE_IFACE = 'org.freedesktop.NetworkManager.Device'
const IP4_IFACE = 'org.freedesktop.NetworkManager.IP4Config'
const IP6_IFACE = 'org.freedesktop.NetworkManager.IP6Config'
const MAX_DEVICES = 128
const MAX_ROUTES = 512
const MAX_READ_MS = 5_000

export interface ProtectedRouteSnapshot {
  apiVersion: 1
  available: boolean
  partial: boolean
  observedAt: string
  protectedRoutes: string[]
}

export interface RouteReadBus {
  connection: { on(event: string, listener: (...args: unknown[]) => void): unknown }
  getInterface<T = DBusInterface>(service: string, path: string, interfaceName: string): PromiseLike<T & DBusInterface>
  close(): PromiseLike<void>
}

export type RouteBusFactory = () => RouteReadBus

interface Properties {
  $readProp(name: string): PromiseLike<unknown>
}
interface Manager extends Properties {
  GetDevices(): Promise<string[]>
}

const pathPattern = /^\/(?:[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*)?$/

function validPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && pathPattern.test(value) && value !== '/'
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : null
}

function routeCidr(address: unknown, prefix: unknown): string | null {
  if (typeof address !== 'string' || address.length > 64 || isIP(address) === 0
    || typeof prefix !== 'number' || !Number.isInteger(prefix)
    || prefix < 0 || prefix > (isIP(address) === 4 ? 32 : 128)) return null
  return `${address}/${prefix}`
}

function hostRoute(address: unknown): string | null {
  if (typeof address !== 'string' || address.length > 64) return null
  const family = isIP(address)
  return family === 4 ? `${address}/32` : family === 6 ? `${address}/128` : null
}

/** Parse only documented NetworkManager RouteData/AddressData fields. */
export function parseProtectedRouteProperties(
  addressData: unknown,
  routeData: unknown,
  gateway: unknown,
): { routes: string[]; partial: boolean } {
  const routes = new Set<string>()
  let partial = false
  if (!Array.isArray(addressData) || addressData.length < 1 || addressData.length > 32) partial = true
  else for (const entry of addressData) {
    const item = record(dbus.toPlain(entry))
    const cidr = item ? routeCidr(item.address, item.prefix) : null
    if (cidr) routes.add(cidr)
    else partial = true
  }

  if (!Array.isArray(routeData) || routeData.length > MAX_ROUTES) partial = true
  else for (const entry of routeData) {
    const item = record(dbus.toPlain(entry))
    const cidr = item ? routeCidr(item.dest, item.prefix) : null
    if (cidr && !cidr.endsWith('/0')) routes.add(cidr)
    else if (!cidr) partial = true
    if (item?.['next-hop'] !== undefined && item['next-hop'] !== '') {
      const nextHop = hostRoute(item['next-hop'])
      if (nextHop) routes.add(nextHop)
      else partial = true
    }
  }

  if (gateway !== undefined && gateway !== null && gateway !== '') {
    const route = hostRoute(gateway)
    if (route) routes.add(route)
    else partial = true
  }
  return { routes: [...routes].slice(0, MAX_ROUTES), partial }
}

function createSystemBus(): RouteReadBus {
  return dbus.createClient({ socket: '/run/dbus/system_bus_socket', timeout: 1_500, maxMessageSize: 64 * 1024 }) as unknown as RouteReadBus
}

export class NetworkManagerRouteReader {
  constructor(
    private readonly busFactory: RouteBusFactory = createSystemBus,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly now: () => Date = () => new Date(),
    private readonly timeoutMs = MAX_READ_MS,
  ) {}

  async readProtectedRoutes(): Promise<ProtectedRouteSnapshot> {
    const observedAt = this.now().toISOString()
    if (this.platform !== 'linux') {
      return { apiVersion: 1, available: false, partial: false, observedAt, protectedRoutes: [] }
    }
    let bus: RouteReadBus
    try {
      bus = this.busFactory()
      bus.connection.on('error', () => undefined)
    } catch {
      return { apiVersion: 1, available: false, partial: false, observedAt, protectedRoutes: [] }
    }
    let timer: NodeJS.Timeout | undefined
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      try { await bus.close() } catch { /* D-Bus teardown is best effort. */ }
    }
    try {
      const read = async (): Promise<ProtectedRouteSnapshot> => {
        const manager = await bus.getInterface<Manager>(SERVICE, ROOT_PATH, SERVICE)
        const paths = await manager.GetDevices()
        if (!Array.isArray(paths) || paths.length > MAX_DEVICES) throw new Error('invalid-device-list')
        const routes = new Set<string>()
        let partial = false
        for (const path of paths) {
          if (!validPath(path)) { partial = true; continue }
          try {
            const device = await bus.getInterface<Properties>(SERVICE, path, DEVICE_IFACE)
            const [stateValue, ipv4Value, ipv6Value] = await Promise.all([
              device.$readProp('State'), device.$readProp('Ip4Config'), device.$readProp('Ip6Config'),
            ])
            if (Number(dbus.toPlain(stateValue)) !== 100) continue
            let readableConfigCount = 0
            for (const [configPathValue, iface] of [[ipv4Value, IP4_IFACE], [ipv6Value, IP6_IFACE]] as const) {
              const configPath = dbus.toPlain<unknown>(configPathValue)
              if (configPath === undefined || configPath === null || configPath === '/') continue
              if (!validPath(configPath)) { partial = true; continue }
              try {
                const config = await bus.getInterface<Properties>(SERVICE, configPath, iface)
                readableConfigCount += 1
                const [addressValue, routeValue, gatewayValue] = await Promise.all([
                  config.$readProp('AddressData'), config.$readProp('RouteData'), config.$readProp('Gateway'),
                ])
                const parsed = parseProtectedRouteProperties(
                  dbus.toPlain(addressValue), dbus.toPlain(routeValue), dbus.toPlain(gatewayValue),
                )
                parsed.routes.forEach(route => routes.add(route))
                partial ||= parsed.partial
              } catch { partial = true }
            }
            if (readableConfigCount === 0) partial = true
          } catch { partial = true }
        }
        if (routes.size > MAX_ROUTES) partial = true
        return { apiVersion: 1, available: true, partial, observedAt, protectedRoutes: [...routes].slice(0, MAX_ROUTES) }
      }
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          void close()
          reject(new Error('route-read-timeout'))
        }, this.timeoutMs)
      })
      return await Promise.race([read(), timeout])
    } catch {
      return { apiVersion: 1, available: false, partial: false, observedAt, protectedRoutes: [] }
    } finally {
      if (timer) clearTimeout(timer)
      await close()
    }
  }
}
