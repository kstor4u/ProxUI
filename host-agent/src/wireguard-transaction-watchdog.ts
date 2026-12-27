import { getWireGuardRecoveryReason, hasActiveWireGuardTransaction, type WireGuardTransaction } from './wireguard-transaction.js'

export interface WireGuardWatchdogJournal {
  findActive(): Promise<WireGuardTransaction | null>
  load(transactionId: string): Promise<WireGuardTransaction | null>
  transition(
    transactionId: string,
    nextState: 'rolling_back' | 'rolled_back' | 'unknown',
    nowMonotonicMs: number,
    evidence?: { rollbackVerified?: boolean },
  ): Promise<WireGuardTransaction>
}

export interface WireGuardRollbackAdapter {
  /** Must resolve true only after NetworkManager confirms the checkpoint was restored. */
  rollback(transaction: WireGuardTransaction): Promise<boolean>
}

export interface WireGuardWatchdogResult {
  transactionId: string
  outcome: 'no-active-transaction' | 'rolled-back' | 'rollback-unverified' | 'recovery-failed'
}

export class WireGuardTransactionWatchdog {
  private timer: NodeJS.Timeout | undefined
  private activeTransactionId: string | undefined
  private running: Promise<WireGuardWatchdogResult> | undefined

  constructor(
    private readonly journal: WireGuardWatchdogJournal,
    private readonly rollbackAdapter: WireGuardRollbackAdapter,
    private readonly bootId: () => string,
    private readonly monotonicNow: () => number,
  ) {}

  /** Called during agent startup. It recovers transactions left by a crash or reboot. */
  async recoverPending(): Promise<WireGuardWatchdogResult> {
    const transaction = await this.journal.findActive()
    if (!transaction || !hasActiveWireGuardTransaction(transaction)) {
      return { transactionId: '', outcome: 'no-active-transaction' }
    }
    const reason = getWireGuardRecoveryReason(transaction, this.bootId(), this.monotonicNow())
    if (reason === null) return { transactionId: transaction.transactionId, outcome: 'no-active-transaction' }
    return this.rollback(transaction.transactionId)
  }

  /** Arms an in-process deadline; recoverPending() covers process restarts. */
  async arm(transactionId: string): Promise<void> {
    const transaction = await this.journal.load(transactionId)
    if (!transaction || !hasActiveWireGuardTransaction(transaction)) throw new Error('wireguard-transaction-not-active')
    if (this.activeTransactionId && this.activeTransactionId !== transactionId) {
      throw new Error('wireguard-watchdog-already-armed')
    }
    if (this.timer) clearTimeout(this.timer)
    this.activeTransactionId = transactionId
    const remaining = Math.max(0, Math.min(180_000, transaction.deadlineMonotonicMs - this.monotonicNow()))
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.rollback(transactionId)
    }, remaining)
    this.timer.unref?.()
  }

  async confirm(transactionId: string): Promise<void> {
    if (this.activeTransactionId !== transactionId) throw new Error('wireguard-watchdog-transaction-mismatch')
    const transaction = await this.journal.load(transactionId)
    if (transaction?.state !== 'committed') throw new Error('wireguard-transaction-not-committed')
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.activeTransactionId = undefined
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.activeTransactionId = undefined
  }

  private async rollback(transactionId: string): Promise<WireGuardWatchdogResult> {
    if (this.running) return this.running
    this.running = this.performRollback(transactionId)
    try {
      return await this.running
    } finally {
      this.running = undefined
      if (this.activeTransactionId === transactionId) this.activeTransactionId = undefined
    }
  }

  private async performRollback(transactionId: string): Promise<WireGuardWatchdogResult> {
    try {
      const current = await this.journal.load(transactionId)
      if (!current || !hasActiveWireGuardTransaction(current)) {
        return { transactionId, outcome: 'no-active-transaction' }
      }
      let rollingBack = current
      if (current.state !== 'rolling_back') {
        rollingBack = await this.journal.transition(transactionId, 'rolling_back', this.monotonicNow())
      }
      let verified = false
      try {
        verified = await this.rollbackAdapter.rollback(rollingBack)
      } catch {
        verified = false
      }
      if (verified) {
        await this.journal.transition(transactionId, 'rolled_back', this.monotonicNow(), { rollbackVerified: true })
        return { transactionId, outcome: 'rolled-back' }
      }
      await this.journal.transition(transactionId, 'unknown', this.monotonicNow())
      return { transactionId, outcome: 'rollback-unverified' }
    } catch {
      return { transactionId, outcome: 'recovery-failed' }
    }
  }
}
