import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createWireGuardTransaction,
  transitionWireGuardTransaction,
  type WireGuardTransaction,
} from './wireguard-transaction.js'
import { WireGuardTransactionWatchdog, type WireGuardWatchdogJournal } from './wireguard-transaction-watchdog.js'

const BOOT_ID = '123e4567-e89b-42d3-a456-426614174000'
const TRANSACTION_ID = '123e4567-e89b-42d3-a456-426614174001'

function harness() {
  let transaction: WireGuardTransaction | null = createWireGuardTransaction({
    transactionId: TRANSACTION_ID,
    profileUuid: '123e4567-e89b-42d3-a456-426614174002',
    interfaceName: 'wg-proxui0',
    checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/12',
    devicePaths: ['/org/freedesktop/NetworkManager/Devices/2'],
    bootId: BOOT_ID,
    nowMonotonicMs: 1_000,
  })
  let now = 1_000
  const journal: WireGuardWatchdogJournal = {
    findActive: async () => transaction && !['committed', 'rolled_back'].includes(transaction.state) ? transaction : null,
    load: async () => transaction,
    transition: async (_id, state, time, evidence) => {
      if (!transaction) throw new Error('missing')
      transaction = transitionWireGuardTransaction(transaction, state, time, evidence)
      return transaction
    },
  }
  return {
    journal,
    get transaction() { return transaction },
    set transaction(value: WireGuardTransaction | null) { transaction = value },
    setNow(value: number) { now = value },
    now: () => now,
  }
}

afterEach(() => vi.useRealTimers())

describe('WireGuard transaction watchdog', () => {
  it('recovers a pending transaction at startup and records verified rollback', async () => {
    const h = harness()
    const rollback = vi.fn(async () => true)
    const watchdog = new WireGuardTransactionWatchdog(h.journal, { rollback }, () => BOOT_ID, h.now)
    const result = await watchdog.recoverPending()
    expect(result).toEqual({ transactionId: TRANSACTION_ID, outcome: 'rolled-back' })
    expect(rollback).toHaveBeenCalledOnce()
    expect(h.transaction?.state).toBe('rolled_back')
  })

  it('marks the transaction unknown when rollback cannot be verified', async () => {
    const h = harness()
    const watchdog = new WireGuardTransactionWatchdog(h.journal, { rollback: async () => false }, () => BOOT_ID, h.now)
    const result = await watchdog.recoverPending()
    expect(result.outcome).toBe('rollback-unverified')
    expect(h.transaction?.state).toBe('unknown')
  })

  it('recovers a transaction created under a different boot ID', async () => {
    const h = harness()
    const rollback = vi.fn(async () => true)
    h.setNow(500) // CLOCK_MONOTONIC restarts from a lower value after reboot.
    const watchdog = new WireGuardTransactionWatchdog(h.journal, { rollback }, () => '123e4567-e89b-42d3-a456-426614174099', h.now)
    expect((await watchdog.recoverPending()).outcome).toBe('rolled-back')
    expect(rollback).toHaveBeenCalledOnce()
  })

  it('runs rollback when the in-process deadline expires', async () => {
    vi.useFakeTimers()
    const h = harness()
    const rollback = vi.fn(async () => true)
    const watchdog = new WireGuardTransactionWatchdog(h.journal, { rollback }, () => BOOT_ID, h.now)
    await watchdog.arm(TRANSACTION_ID)
    h.setNow(121_000)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.transaction?.state).toBe('rolled_back')
    expect(rollback).toHaveBeenCalledOnce()
    watchdog.close()
  })

  it('cannot disarm before the journal records a committed transaction', async () => {
    const h = harness()
    const watchdog = new WireGuardTransactionWatchdog(h.journal, { rollback: async () => true }, () => BOOT_ID, h.now)
    await watchdog.arm(TRANSACTION_ID)
    await expect(watchdog.confirm(TRANSACTION_ID)).rejects.toThrow('wireguard-transaction-not-committed')
    watchdog.close()
  })

  it('recovers unknown transactions through the rollback adapter', async () => {
    const h = harness()
    h.transaction = transitionWireGuardTransaction(h.transaction!, 'unknown', 2_000)
    const watchdog = new WireGuardTransactionWatchdog(h.journal, { rollback: async () => true }, () => BOOT_ID, h.now)
    await expect(watchdog.arm(TRANSACTION_ID)).resolves.toBeUndefined()
    watchdog.close()
    await watchdog.recoverPending()
    expect(h.transaction?.state).toBe('rolled_back')
  })

  it('coalesces concurrent startup recovery attempts into one rollback', async () => {
    const h = harness()
    let releaseRollback: (() => void) | undefined
    const rollbackGate = new Promise<void>((resolve) => { releaseRollback = resolve })
    const rollback = vi.fn(async () => {
      await rollbackGate
      return true
    })
    const watchdog = new WireGuardTransactionWatchdog(h.journal, { rollback }, () => BOOT_ID, h.now)

    const first = watchdog.recoverPending()
    const second = watchdog.recoverPending()
    await vi.waitFor(() => expect(rollback).toHaveBeenCalledOnce())
    releaseRollback?.()

    const results = await Promise.all([first, second])
    expect(results).toEqual([
      { transactionId: TRANSACTION_ID, outcome: 'rolled-back' },
      { transactionId: TRANSACTION_ID, outcome: 'rolled-back' },
    ])
    expect(rollback).toHaveBeenCalledOnce()
    expect(h.transaction?.state).toBe('rolled_back')
  })

})
