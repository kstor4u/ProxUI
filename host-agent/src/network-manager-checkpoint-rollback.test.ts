import { describe, expect, it, vi } from 'vitest'
import { isCheckpointRollbackVerified, NetworkManagerCheckpointRollbackAdapter } from './network-manager-checkpoint-rollback.js'
import type { WireGuardTransaction } from './wireguard-transaction.js'

const DEVICE = '/org/freedesktop/NetworkManager/Devices/2'
const CHECKPOINT = '/org/freedesktop/NetworkManager/Checkpoint/12'

function transaction(): WireGuardTransaction {
  return {
    schemaVersion: 1,
    transactionId: '123e4567-e89b-42d3-a456-426614174001',
    profileUuid: '123e4567-e89b-42d3-a456-426614174002',
    interfaceName: 'wg-proxui0',
    checkpointPath: CHECKPOINT,
    devicePaths: [DEVICE],
    bootId: '123e4567-e89b-42d3-a456-426614174000',
    createdAtMonotonicMs: 1_000,
    deadlineMonotonicMs: 121_000,
    state: 'rolling_back',
  }
}

describe('NetworkManager checkpoint rollback adapter', () => {
  it('accepts only complete successful per-device rollback results', () => {
    expect(isCheckpointRollbackVerified({ [DEVICE]: 0 }, [DEVICE])).toBe(true)
    expect(isCheckpointRollbackVerified({ [DEVICE]: 1 }, [DEVICE])).toBe(false)
    expect(isCheckpointRollbackVerified({}, [DEVICE])).toBe(false)
    expect(isCheckpointRollbackVerified({ [DEVICE]: 0, '/org/freedesktop/NetworkManager/Devices/3': 0 }, [DEVICE])).toBe(false)
    expect(isCheckpointRollbackVerified({ [DEVICE]: 0 }, [])).toBe(false)
    expect(isCheckpointRollbackVerified({ [DEVICE]: 0 }, null as unknown as string[])).toBe(false)
    expect(isCheckpointRollbackVerified({ [DEVICE]: 0 }, [DEVICE, DEVICE])).toBe(false)
  })

  it('requires both NetworkManager device success and independent management reachability', async () => {
    const close = vi.fn(async () => undefined)
    const verify = vi.fn(async () => true)
    const rollback = vi.fn(async () => ({ [DEVICE]: 0 }))
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async () => ({ CheckpointRollback: rollback })),
      close,
    }
    const adapter = new NetworkManagerCheckpointRollbackAdapter(verify, () => bus as never)
    expect(await adapter.rollback(transaction())).toBe(true)
    expect(rollback).toHaveBeenCalledWith(CHECKPOINT)
    expect(verify).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('fails closed when any device rollback or reachability verification fails', async () => {
    const verify = vi.fn(async () => false)
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async () => ({ CheckpointRollback: async () => ({ [DEVICE]: 0 }) })),
      close: vi.fn(async () => undefined),
    }
    const adapter = new NetworkManagerCheckpointRollbackAdapter(verify, () => bus as never)
    expect(await adapter.rollback(transaction())).toBe(false)
    expect(verify).toHaveBeenCalledOnce()

    const failedBus = {
      ...bus,
      getInterface: vi.fn(async () => ({ CheckpointRollback: async () => ({ [DEVICE]: 3 }) })),
    }
    const failed = new NetworkManagerCheckpointRollbackAdapter(vi.fn(async () => true), () => failedBus as never)
    expect(await failed.rollback(transaction())).toBe(false)
  })

  it('does not contact NetworkManager for malformed checkpoint or device paths', async () => {
    const busFactory = vi.fn()
    const adapter = new NetworkManagerCheckpointRollbackAdapter(async () => true, busFactory as never)
    expect(await adapter.rollback({ ...transaction(), checkpointPath: '/bad/path' })).toBe(false)
    expect(await adapter.rollback({ ...transaction(), devicePaths: ['/bad/device'] })).toBe(false)
    expect(busFactory).not.toHaveBeenCalled()
  })

  it('returns false when D-Bus or the independent probe fails and always closes the bus', async () => {
    const close = vi.fn(async () => undefined)
    const bus = {
      connection: { on: vi.fn() },
      getInterface: vi.fn(async () => ({ CheckpointRollback: async () => { throw new Error('private dbus detail') } })),
      close,
    }
    const adapter = new NetworkManagerCheckpointRollbackAdapter(async () => true, () => bus as never)
    expect(await adapter.rollback(transaction())).toBe(false)
    expect(close).toHaveBeenCalledOnce()
  })

  it('rejects duplicate and non-array device lists before opening D-Bus', async () => {
    const busFactory = vi.fn()
    const adapter = new NetworkManagerCheckpointRollbackAdapter(async () => true, busFactory as never)
    expect(await adapter.rollback({ ...transaction(), devicePaths: [DEVICE, DEVICE] })).toBe(false)
    expect(await adapter.rollback({ ...transaction(), devicePaths: null as unknown as string[] })).toBe(false)
    expect(busFactory).not.toHaveBeenCalled()
  })

})
