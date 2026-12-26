import { describe, expect, it } from 'vitest'
import {
  createWireGuardTransaction,
  getWireGuardRecoveryReason,
  hasActiveWireGuardTransaction,
  isWireGuardTransactionExpired,
  parseWireGuardTransaction,
  transitionWireGuardTransaction,
} from './wireguard-transaction.js'

const BOOT_ID = '123e4567-e89b-42d3-a456-426614174000'
const TRANSACTION_ID = '123e4567-e89b-42d3-a456-426614174001'
const PROFILE_UUID = '123e4567-e89b-42d3-a456-426614174002'

function createTransaction() {
  return createWireGuardTransaction({
    transactionId: TRANSACTION_ID,
    profileUuid: PROFILE_UUID,
    interfaceName: 'wg-proxui0',
    checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/12',
    devicePaths: ['/org/freedesktop/NetworkManager/Devices/2'],
    bootId: BOOT_ID,
    nowMonotonicMs: 10_000,
  })
}

describe('WireGuard transaction state machine', () => {
  it('creates a bounded checkpointed transaction with no secret-bearing fields', () => {
    const transaction = createTransaction()
    expect(transaction.state).toBe('checkpointed')
    expect(transaction.deadlineMonotonicMs - transaction.createdAtMonotonicMs).toBe(120_000)
    expect(Object.keys(transaction).sort()).toEqual([
      'bootId', 'checkpointPath', 'createdAtMonotonicMs', 'deadlineMonotonicMs',
      'devicePaths', 'interfaceName', 'profileUuid', 'schemaVersion', 'state', 'transactionId',
    ])
  })

  it('allows the valid activation, confirmation and commit sequence', () => {
    const checkpointed = createTransaction()
    const activating = transitionWireGuardTransaction(checkpointed, 'activating', 11_000)
    const awaiting = transitionWireGuardTransaction(activating, 'awaiting_confirmation', 12_000, { postconditionsVerified: true })
    const committed = transitionWireGuardTransaction(awaiting, 'committed', 13_000, { confirmationReceived: true, postconditionsVerified: true })

    expect(committed.state).toBe('committed')
    expect(hasActiveWireGuardTransaction(committed)).toBe(false)
  })

  it('allows rollback from every non-terminal pre-commit state', () => {
    const checkpointed = createTransaction()
    const rollingBack = transitionWireGuardTransaction(checkpointed, 'rolling_back', 11_000)
    const rolledBack = transitionWireGuardTransaction(rollingBack, 'rolled_back', 12_000, { rollbackVerified: true })
    expect(rolledBack.state).toBe('rolled_back')
    expect(hasActiveWireGuardTransaction(rolledBack)).toBe(false)
  })

  it('rejects invalid transitions and never permits committing an unknown transaction', () => {
    const transaction = createTransaction()
    expect(() => transitionWireGuardTransaction(transaction, 'committed', 11_000, { confirmationReceived: true, postconditionsVerified: true })).toThrow(
      'invalid-wireguard-transaction-transition',
    )
    const unknown = transitionWireGuardTransaction(transaction, 'unknown', 11_000)
    expect(() => transitionWireGuardTransaction(unknown, 'committed', 12_000, { confirmationReceived: true, postconditionsVerified: true })).toThrow(
      'invalid-wireguard-transaction-transition',
    )
  })

  it('requires explicit evidence before confirmation, commit and rollback completion', () => {
    const transaction = createTransaction()
    const activating = transitionWireGuardTransaction(transaction, 'activating', 11_000)
    expect(() => transitionWireGuardTransaction(activating, 'awaiting_confirmation', 12_000)).toThrow(
      'invalid-wireguard-transaction-transition',
    )
    const awaiting = transitionWireGuardTransaction(activating, 'awaiting_confirmation', 12_000, { postconditionsVerified: true })
    expect(() => transitionWireGuardTransaction(awaiting, 'committed', 13_000)).toThrow(
      'invalid-wireguard-transaction-transition',
    )
    const rollingBack = transitionWireGuardTransaction(transaction, 'rolling_back', 11_000)
    expect(() => transitionWireGuardTransaction(rollingBack, 'rolled_back', 12_000)).toThrow(
      'invalid-wireguard-transaction-transition',
    )
  })

  it('does not allow a deadline to be extended and blocks commit at or after expiry', () => {
    const transaction = createTransaction()
    expect(isWireGuardTransactionExpired(transaction, 129_999)).toBe(false)
    expect(isWireGuardTransactionExpired(transaction, 130_000)).toBe(true)
    expect(() => transitionWireGuardTransaction(transaction, 'activating', 130_000)).toThrow(
      'invalid-wireguard-transaction-transition',
    )
    expect(transitionWireGuardTransaction(transaction, 'rolling_back', 130_000).state).toBe('rolling_back')
  })


  it('permits rollback after reboot resets the monotonic clock but never permits commit', () => {
    const transaction = createTransaction()
    expect(() => transitionWireGuardTransaction(transaction, 'activating', 500)).toThrow(
      'invalid-wireguard-transaction-transition',
    )
    expect(transitionWireGuardTransaction(transaction, 'rolling_back', 500).state).toBe('rolling_back')
  })

  it('requires recovery after a boot ID change and after an expired confirmation window', () => {
    const transaction = createTransaction()
    expect(getWireGuardRecoveryReason(transaction, BOOT_ID, 11_000)).toBe('pending-transaction')
    expect(getWireGuardRecoveryReason(transaction, '123e4567-e89b-42d3-a456-426614174099', 11_000)).toBe('boot-changed')
    const awaiting = transitionWireGuardTransaction(
      transitionWireGuardTransaction(transaction, 'activating', 11_000),
      'awaiting_confirmation',
      12_000,
      { postconditionsVerified: true },
    )
    expect(getWireGuardRecoveryReason(awaiting, BOOT_ID, 130_000)).toBe('deadline-expired')
    expect(getWireGuardRecoveryReason(awaiting, BOOT_ID, 12_500)).toBe('pending-confirmation')
    const activating = transitionWireGuardTransaction(transaction, 'activating', 11_000)
    expect(getWireGuardRecoveryReason(activating, BOOT_ID, 11_500)).toBe('pending-transaction')
    expect(() => transitionWireGuardTransaction(transaction, 'activating', 9_999)).toThrow(
      'invalid-wireguard-transaction-transition',
    )
  })

  it('rejects an empty device list, duplicate devices, bad D-Bus paths and unbounded timeouts', () => {
    expect(() => createWireGuardTransaction({ ...{
      transactionId: TRANSACTION_ID, profileUuid: PROFILE_UUID, interfaceName: 'wg0',
      checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/1', devicePaths: [],
      bootId: BOOT_ID, nowMonotonicMs: 1_000,
    } })).toThrow('invalid-wireguard-transaction')
    expect(() => createWireGuardTransaction({
      transactionId: TRANSACTION_ID, profileUuid: PROFILE_UUID, interfaceName: 'wg0',
      checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/1',
      devicePaths: ['/org/freedesktop/NetworkManager/Devices/2', '/org/freedesktop/NetworkManager/Devices/2'],
      bootId: BOOT_ID, nowMonotonicMs: 1_000,
    })).toThrow('invalid-wireguard-transaction')
    expect(() => createWireGuardTransaction({
      transactionId: TRANSACTION_ID, profileUuid: PROFILE_UUID, interfaceName: 'wg0',
      checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/1',
      devicePaths: ['/org/freedesktop/NetworkManager/Devices/2/extra'],
      bootId: BOOT_ID, nowMonotonicMs: 1_000,
    })).toThrow('invalid-wireguard-transaction')
    expect(() => createWireGuardTransaction({
      transactionId: TRANSACTION_ID, profileUuid: PROFILE_UUID, interfaceName: 'wg0',
      checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/1',
      devicePaths: ['/org/freedesktop/NetworkManager/Devices/2'],
      bootId: BOOT_ID, nowMonotonicMs: 1_000, timeoutMs: 10_000,
    })).toThrow('invalid-wireguard-transaction-timeout')
    expect(() => createWireGuardTransaction({
      transactionId: TRANSACTION_ID, profileUuid: PROFILE_UUID, interfaceName: '..',
      checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/1',
      devicePaths: ['/org/freedesktop/NetworkManager/Devices/2'],
      bootId: BOOT_ID, nowMonotonicMs: 1_000,
    })).toThrow('invalid-wireguard-transaction')
  })

  it('rejects journal objects with unknown or secret-bearing fields', () => {
    const transaction = createTransaction()
    expect(parseWireGuardTransaction(transaction)).toEqual(transaction)
    expect(() => parseWireGuardTransaction({ ...transaction, privateKey: 'secret' })).toThrow(
      'invalid-wireguard-transaction',
    )
    expect(() => parseWireGuardTransaction({ ...transaction, devicePaths: new Array(1) })).toThrow(
      'invalid-wireguard-transaction',
    )
    expect(() => parseWireGuardTransaction({ ...transaction, interfaceName: 123 })).toThrow(
      'invalid-wireguard-transaction',
    )
    expect(() => parseWireGuardTransaction({ ...transaction, psK: 'secret' })).toThrow(
      'invalid-wireguard-transaction',
    )
  })

  it('returns no recovery requirement for terminal transactions', () => {
    const transaction = createTransaction()
    const committed = transitionWireGuardTransaction(
      transitionWireGuardTransaction(
        transitionWireGuardTransaction(transaction, 'activating', 11_000),
        'awaiting_confirmation',
        12_000,
        { postconditionsVerified: true },
      ),
      'committed',
      13_000,
      { confirmationReceived: true, postconditionsVerified: true },
    )
    expect(getWireGuardRecoveryReason(committed, '123e4567-e89b-42d3-a456-426614174099', 200_000)).toBeNull()
  })
})
