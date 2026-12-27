import dbus, { type DBusInterface } from 'dbus-native'
import type { WireGuardTransaction } from './wireguard-transaction.js'
import type { WireGuardRollbackAdapter } from './wireguard-transaction-watchdog.js'

const SERVICE = 'org.freedesktop.NetworkManager'
const ROOT_PATH = '/org/freedesktop/NetworkManager'
const MANAGER_IFACE = 'org.freedesktop.NetworkManager'
const CHECKPOINT_PATH = /^\/org\/freedesktop\/NetworkManager\/Checkpoint\/[0-9]+$/
const DEVICE_PATH = /^\/org\/freedesktop\/NetworkManager\/Devices\/[0-9]+$/

interface RollbackManager extends DBusInterface {
  CheckpointRollback(checkpoint: string): PromiseLike<unknown>
}

interface RollbackBus {
  connection: { on(event: string, listener: (...args: unknown[]) => void): unknown }
  getInterface<T = DBusInterface>(service: string, path: string, interfaceName: string): PromiseLike<T & DBusInterface>
  close(): PromiseLike<void>
}

export type RollbackBusFactory = () => RollbackBus

function createSystemBus(): RollbackBus {
  return dbus.createClient({
    socket: '/run/dbus/system_bus_socket',
    timeout: 5_000,
    maxMessageSize: 64 * 1024,
  }) as unknown as RollbackBus
}

/** Require one successful result for every original checkpoint device and no extras. */
export function isCheckpointRollbackVerified(value: unknown, devicePaths: string[]): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Array.isArray(devicePaths) || devicePaths.length < 1 || devicePaths.length > 16
    || devicePaths.some(path => typeof path !== 'string' || !DEVICE_PATH.test(path))
    || new Set(devicePaths).size !== devicePaths.length) return false
  const result = value as Record<string, unknown>
  const keys = Object.keys(result)
  return keys.length === devicePaths.length
    && devicePaths.every(path => Object.hasOwn(result, path) && result[path] === 0)
}

export type ManagementPathVerifier = () => Promise<boolean>

/**
 * Rolls back only the checkpoint recorded in the durable transaction. A successful
 * D-Bus reply is insufficient: every device result and an independent management
 * path probe must succeed before the watchdog may mark the transaction rolled back.
 */
export class NetworkManagerCheckpointRollbackAdapter implements WireGuardRollbackAdapter {
  constructor(
    private readonly verifyManagementPath: ManagementPathVerifier,
    private readonly busFactory: RollbackBusFactory = createSystemBus,
  ) {}

  async rollback(transaction: WireGuardTransaction): Promise<boolean> {
    if (!transaction || typeof transaction !== 'object'
      || typeof transaction.checkpointPath !== 'string' || !CHECKPOINT_PATH.test(transaction.checkpointPath)
      || !Array.isArray(transaction.devicePaths)
      || transaction.devicePaths.length < 1
      || transaction.devicePaths.length > 16
      || new Set(transaction.devicePaths).size !== transaction.devicePaths.length
      || transaction.devicePaths.some(path => typeof path !== 'string' || !DEVICE_PATH.test(path))) return false

    let bus: RollbackBus
    try {
      bus = this.busFactory()
      bus.connection.on('error', () => undefined)
    } catch {
      return false
    }

    try {
      const manager = await bus.getInterface<RollbackManager>(SERVICE, ROOT_PATH, MANAGER_IFACE)
      const rawResult = await manager.CheckpointRollback(transaction.checkpointPath)
      const result = dbus.toPlain<unknown>(rawResult)
      if (!isCheckpointRollbackVerified(result, transaction.devicePaths)) return false
      return await this.verifyManagementPath()
    } catch {
      return false
    } finally {
      try { await bus.close() } catch { /* D-Bus teardown is best effort. */ }
    }
  }
}
