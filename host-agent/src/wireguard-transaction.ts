export type WireGuardTransactionState =
  | 'checkpointed'
  | 'activating'
  | 'awaiting_confirmation'
  | 'rolling_back'
  | 'rolled_back'
  | 'committed'
  | 'unknown'

export interface WireGuardTransaction {
  schemaVersion: 1
  transactionId: string
  profileUuid: string
  interfaceName: string
  checkpointPath: string
  devicePaths: string[]
  bootId: string
  createdAtMonotonicMs: number
  deadlineMonotonicMs: number
  state: WireGuardTransactionState
}

export interface WireGuardTransitionEvidence {
  postconditionsVerified?: boolean
  confirmationReceived?: boolean
  rollbackVerified?: boolean
}

export interface CreateWireGuardTransactionInput {
  transactionId: string
  profileUuid: string
  interfaceName: string
  checkpointPath: string
  devicePaths: string[]
  bootId: string
  nowMonotonicMs: number
  timeoutMs?: number
}

export type WireGuardRecoveryReason = 'boot-changed' | 'deadline-expired' | 'pending-confirmation' | 'pending-transaction' | 'rollback-in-progress'

const DEFAULT_TIMEOUT_MS = 120_000
const MIN_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 180_000
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const BOOT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const INTERFACE_PATTERN = /^[a-zA-Z0-9_.-]{1,15}$/
const CHECKPOINT_PATH_PATTERN = /^\/org\/freedesktop\/NetworkManager\/Checkpoint\/[0-9]+$/
const DEVICE_PATH_PATTERN = /^\/org\/freedesktop\/NetworkManager\/Devices\/[0-9]+$/

const TRANSACTION_KEYS = [
  'schemaVersion',
  'transactionId',
  'profileUuid',
  'interfaceName',
  'checkpointPath',
  'devicePaths',
  'bootId',
  'createdAtMonotonicMs',
  'deadlineMonotonicMs',
  'state',
] as const

const TERMINAL_STATES = new Set<WireGuardTransactionState>(['committed', 'rolled_back'])

function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function assertTransaction(transaction: WireGuardTransaction): void {
  if (transaction.schemaVersion !== 1
    || typeof transaction.transactionId !== 'string' || !UUID_PATTERN.test(transaction.transactionId)
    || typeof transaction.profileUuid !== 'string' || !UUID_PATTERN.test(transaction.profileUuid)
    || typeof transaction.interfaceName !== 'string' || !INTERFACE_PATTERN.test(transaction.interfaceName)
    || transaction.interfaceName === '.' || transaction.interfaceName === '..'
    || typeof transaction.checkpointPath !== 'string' || !CHECKPOINT_PATH_PATTERN.test(transaction.checkpointPath)
    || typeof transaction.bootId !== 'string' || !BOOT_ID_PATTERN.test(transaction.bootId)
    || !Array.isArray(transaction.devicePaths)
    || transaction.devicePaths.length < 1
    || transaction.devicePaths.length > 16
    || new Set(transaction.devicePaths).size !== transaction.devicePaths.length
    || [...transaction.devicePaths].some(path => typeof path !== 'string' || !DEVICE_PATH_PATTERN.test(path))
    || !isSafeInteger(transaction.createdAtMonotonicMs)
    || !isSafeInteger(transaction.deadlineMonotonicMs)
    || transaction.deadlineMonotonicMs <= transaction.createdAtMonotonicMs
    || transaction.deadlineMonotonicMs - transaction.createdAtMonotonicMs < MIN_TIMEOUT_MS
    || transaction.deadlineMonotonicMs - transaction.createdAtMonotonicMs > MAX_TIMEOUT_MS
    || !['checkpointed', 'activating', 'awaiting_confirmation', 'rolling_back', 'rolled_back', 'committed', 'unknown'].includes(transaction.state)) {
    throw new Error('invalid-wireguard-transaction')
  }
}

export function createWireGuardTransaction(input: CreateWireGuardTransactionInput): WireGuardTransaction {
  if (!input || typeof input !== 'object' || !Array.isArray(input.devicePaths)) {
    throw new Error('invalid-wireguard-transaction')
  }
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!isSafeInteger(input.nowMonotonicMs) || !isSafeInteger(timeoutMs)
    || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error('invalid-wireguard-transaction-timeout')
  }

  const transaction: WireGuardTransaction = {
    schemaVersion: 1,
    transactionId: input.transactionId,
    profileUuid: input.profileUuid,
    interfaceName: input.interfaceName,
    checkpointPath: input.checkpointPath,
    devicePaths: [...input.devicePaths],
    bootId: input.bootId,
    createdAtMonotonicMs: input.nowMonotonicMs,
    deadlineMonotonicMs: input.nowMonotonicMs + timeoutMs,
    state: 'checkpointed',
  }
  assertTransaction(transaction)
  return transaction
}

export function parseWireGuardTransaction(value: unknown): WireGuardTransaction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid-wireguard-transaction')
  }

  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== TRANSACTION_KEYS.length || keys.some(key => !TRANSACTION_KEYS.includes(key as typeof TRANSACTION_KEYS[number]))) {
    throw new Error('invalid-wireguard-transaction')
  }

  const transaction = {
    schemaVersion: record.schemaVersion,
    transactionId: record.transactionId,
    profileUuid: record.profileUuid,
    interfaceName: record.interfaceName,
    checkpointPath: record.checkpointPath,
    devicePaths: record.devicePaths,
    bootId: record.bootId,
    createdAtMonotonicMs: record.createdAtMonotonicMs,
    deadlineMonotonicMs: record.deadlineMonotonicMs,
    state: record.state,
  } as WireGuardTransaction
  assertTransaction(transaction)
  return { ...transaction, devicePaths: [...transaction.devicePaths] }
}

const ALLOWED_TRANSITIONS: Record<WireGuardTransactionState, readonly WireGuardTransactionState[]> = {
  checkpointed: ['activating', 'rolling_back', 'unknown'],
  activating: ['awaiting_confirmation', 'rolling_back', 'unknown'],
  awaiting_confirmation: ['committed', 'rolling_back', 'unknown'],
  rolling_back: ['rolled_back', 'unknown'],
  rolled_back: [],
  committed: [],
  unknown: ['rolling_back', 'rolled_back'],
}

export function transitionWireGuardTransaction(
  transaction: WireGuardTransaction,
  nextState: WireGuardTransactionState,
  nowMonotonicMs: number,
  evidence: WireGuardTransitionEvidence = {},
): WireGuardTransaction {
  assertTransaction(transaction)
  if (!isSafeInteger(nowMonotonicMs)
    || (nowMonotonicMs < transaction.createdAtMonotonicMs && !['rolling_back', 'rolled_back', 'unknown'].includes(nextState))
    || !ALLOWED_TRANSITIONS[transaction.state].includes(nextState)
    || (nextState === 'awaiting_confirmation' && evidence.postconditionsVerified !== true)
    || (nextState === 'committed' && (evidence.confirmationReceived !== true || evidence.postconditionsVerified !== true))
    || (nextState === 'rolled_back' && evidence.rollbackVerified !== true)
    || (nowMonotonicMs >= transaction.deadlineMonotonicMs
      && !['rolling_back', 'rolled_back', 'unknown'].includes(nextState))) {
    throw new Error('invalid-wireguard-transaction-transition')
  }

  const next = { ...transaction, devicePaths: [...transaction.devicePaths], state: nextState }
  assertTransaction(next)
  return next
}

export function isWireGuardTransactionExpired(transaction: WireGuardTransaction, nowMonotonicMs: number): boolean {
  assertTransaction(transaction)
  if (!isSafeInteger(nowMonotonicMs)) throw new Error('invalid-wireguard-transaction-time')
  return nowMonotonicMs >= transaction.deadlineMonotonicMs
}

export function getWireGuardRecoveryReason(
  transaction: WireGuardTransaction,
  currentBootId: string,
  nowMonotonicMs: number,
): WireGuardRecoveryReason | null {
  assertTransaction(transaction)
  if (typeof currentBootId !== 'string' || !BOOT_ID_PATTERN.test(currentBootId) || !isSafeInteger(nowMonotonicMs)) {
    throw new Error('invalid-wireguard-recovery-context')
  }
  if (TERMINAL_STATES.has(transaction.state)) return null
  if (transaction.bootId !== currentBootId) return 'boot-changed'
  if (isWireGuardTransactionExpired(transaction, nowMonotonicMs)) return 'deadline-expired'
  if (transaction.state === 'awaiting_confirmation') return 'pending-confirmation'
  if (transaction.state === 'rolling_back') return 'rollback-in-progress'
  return 'pending-transaction'
}

export function hasActiveWireGuardTransaction(transaction: WireGuardTransaction | null): boolean {
  if (transaction === null) return false
  assertTransaction(transaction)
  return !TERMINAL_STATES.has(transaction.state)
}
