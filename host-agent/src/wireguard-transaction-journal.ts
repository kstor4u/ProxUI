import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, rename, unlink, type FileHandle } from 'node:fs/promises'
import { join, parse, resolve, sep } from 'node:path'
import {
  hasActiveWireGuardTransaction,
  parseWireGuardTransaction,
  transitionWireGuardTransaction,
  type WireGuardTransaction,
  type WireGuardTransactionState,
  type WireGuardTransitionEvidence,
} from './wireguard-transaction.js'

const DEFAULT_STATE_DIRECTORY = '/var/lib/proxos-network-agent'
const JOURNAL_DIRECTORY = 'transactions'
const MAX_JOURNAL_BYTES = 16 * 1024
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

interface JournalStoreOptions {
  /** Internal test seam. Production callers must use the fixed default state directory. */
  stateDirectory?: string
}

// The host agent is a single systemd service process; serialize journal mutations across its instances.
let journalMutationQueue: Promise<void> = Promise.resolve()

async function withJournalMutation<T>(operation: () => Promise<T>): Promise<T> {
  const previous = journalMutationQueue
  let release: () => void = () => undefined
  journalMutationQueue = new Promise<void>((resolvePromise) => { release = resolvePromise })
  await previous
  try {
    return await operation()
  } finally {
    release()
  }
}

interface JournalDirectory {
  path: string
  handle: FileHandle
  uid: number
  gid: number
}

function currentOwner(): { uid: number; gid: number } {
  if (typeof process.getuid !== 'function' || typeof process.getgid !== 'function') {
    throw new Error('unsupported-platform')
  }
  return { uid: process.getuid(), gid: process.getgid() }
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

async function assertNoSymlinkPathComponents(path: string): Promise<void> {
  const absolutePath = resolve(path)
  const root = parse(absolutePath).root
  let current = root
  for (const component of absolutePath.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, component)
    const stat = await lstat(current)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('unsafe-journal-path')
  }
}

function assertDirectory(stat: Awaited<ReturnType<typeof lstat>>, uid: number, gid: number): void {
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || stat.gid !== gid || (Number(stat.mode) & 0o777) !== 0o700) {
    throw new Error('unsafe-journal-directory')
  }
}

function assertJournalFile(stat: Awaited<ReturnType<FileHandle['stat']>>, uid: number, gid: number): void {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== uid || stat.gid !== gid || (Number(stat.mode) & 0o777) !== 0o600) {
    throw new Error('unsafe-journal-file')
  }
}

export class WireGuardTransactionJournal {
  private readonly stateDirectory: string

  constructor(options: JournalStoreOptions = {}) {
    this.stateDirectory = resolve(options.stateDirectory ?? DEFAULT_STATE_DIRECTORY)
  }

  private async openJournalDirectory(): Promise<JournalDirectory> {
    const owner = currentOwner()
    await assertNoSymlinkPathComponents(this.stateDirectory)
    assertDirectory(await lstat(this.stateDirectory), owner.uid, owner.gid)

    const directoryPath = join(this.stateDirectory, JOURNAL_DIRECTORY)
    let created = false
    try {
      await mkdir(directoryPath, { mode: 0o700 })
      created = true
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
    }

    if (created) {
      const parentHandle = await open(this.stateDirectory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
      try {
        assertDirectory(await parentHandle.stat(), owner.uid, owner.gid)
        await parentHandle.sync()
      } finally {
        await parentHandle.close()
      }
    }

    await assertNoSymlinkPathComponents(directoryPath)
    assertDirectory(await lstat(directoryPath), owner.uid, owner.gid)
    const handle = await open(directoryPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    assertDirectory(await handle.stat(), owner.uid, owner.gid)
    return { path: directoryPath, handle, uid: owner.uid, gid: owner.gid }
  }

  private async writeTemporary(directory: JournalDirectory, transaction: WireGuardTransaction): Promise<{ path: string; handle: FileHandle }> {
    const payload = Buffer.from(JSON.stringify(parseWireGuardTransaction(transaction)), 'utf8')
    if (payload.length < 1 || payload.length > MAX_JOURNAL_BYTES) throw new Error('invalid-journal-size')

    const path = join(directory.path, `.tmp-${randomUUID()}`)
    const handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    )
    try {
      assertJournalFile(await handle.stat(), directory.uid, directory.gid)
      await handle.writeFile(payload)
      const writtenStat = await handle.stat()
      assertJournalFile(writtenStat, directory.uid, directory.gid)
      if (writtenStat.size !== payload.length) throw new Error('invalid-journal-size')
      await handle.sync()
      return { path, handle }
    } catch (error) {
      try { await handle.close() } catch { /* Best-effort descriptor cleanup. */ }
      try { await unlink(path) } catch { /* Best-effort temporary-file cleanup. */ }
      throw error
    }
  }

  async create(transaction: WireGuardTransaction): Promise<void> {
    return withJournalMutation(() => this.createUnlocked(transaction))
  }

  private async createUnlocked(transaction: WireGuardTransaction): Promise<void> {
    let directory: JournalDirectory | undefined
    let temporaryPath: string | undefined
    let fileHandle: FileHandle | undefined
    let publishedPath: string | undefined

    try {
      const parsed = parseWireGuardTransaction(transaction)
      if (parsed.state !== 'checkpointed') throw new Error('invalid-initial-transaction-state')
      if ((await this.list()).some(hasActiveWireGuardTransaction)) throw new Error('active-transaction-already-exists')
      directory = await this.openJournalDirectory()
      const finalPath = join(directory.path, `${parsed.transactionId}.json`)
      const temporary = await this.writeTemporary(directory, parsed)
      temporaryPath = temporary.path
      fileHandle = temporary.handle
      await fileHandle.close()
      fileHandle = undefined
      await link(temporaryPath, finalPath)
      publishedPath = finalPath
      await unlink(temporaryPath)
      temporaryPath = undefined
      await directory.handle.sync()
    } catch {
      if (publishedPath) {
        try { await unlink(publishedPath) } catch { /* Best-effort rollback after failed publication. */ }
        if (directory) {
          try { await directory.handle.sync() } catch { /* Preserve generic failure. */ }
        }
      }
      throw new Error('wireguard-transaction-journal-create-failed')
    } finally {
      if (fileHandle) {
        try { await fileHandle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
      if (temporaryPath) {
        try { await unlink(temporaryPath) } catch { /* Best-effort temporary-file cleanup. */ }
      }
      if (directory) {
        try { await directory.handle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
    }
  }

  async transition(
    transactionId: string,
    nextState: WireGuardTransactionState,
    nowMonotonicMs: number,
    evidence: WireGuardTransitionEvidence = {},
  ): Promise<WireGuardTransaction> {
    return withJournalMutation(() => this.transitionUnlocked(transactionId, nextState, nowMonotonicMs, evidence))
  }

  private async transitionUnlocked(
    transactionId: string,
    nextState: WireGuardTransactionState,
    nowMonotonicMs: number,
    evidence: WireGuardTransitionEvidence,
  ): Promise<WireGuardTransaction> {
    try {
      const current = await this.load(transactionId)
      if (!current) throw new Error('transaction-not-found')
      const next = transitionWireGuardTransaction(current, nextState, nowMonotonicMs, evidence)
      await this.writeUpdate(next)
      return next
    } catch {
      throw new Error('wireguard-transaction-journal-transition-failed')
    }
  }

  private async writeUpdate(transaction: WireGuardTransaction): Promise<void> {
    let directory: JournalDirectory | undefined
    let temporaryPath: string | undefined
    let fileHandle: FileHandle | undefined

    try {
      const parsed = parseWireGuardTransaction(transaction)
      directory = await this.openJournalDirectory()
      const current = await this.load(parsed.transactionId)
      if (!current
        || current.transactionId !== parsed.transactionId
        || current.profileUuid !== parsed.profileUuid
        || current.interfaceName !== parsed.interfaceName
        || current.checkpointPath !== parsed.checkpointPath
        || current.bootId !== parsed.bootId
        || current.createdAtMonotonicMs !== parsed.createdAtMonotonicMs
        || current.deadlineMonotonicMs !== parsed.deadlineMonotonicMs
        || current.devicePaths.length !== parsed.devicePaths.length
        || current.devicePaths.some((path, index) => path !== parsed.devicePaths[index])) {
        throw new Error('immutable-journal-fields-changed')
      }

      const finalPath = join(directory.path, `${parsed.transactionId}.json`)
      const existingStat = await lstat(finalPath)
      assertJournalFile(existingStat, directory.uid, directory.gid)

      const temporary = await this.writeTemporary(directory, parsed)
      temporaryPath = temporary.path
      fileHandle = temporary.handle
      await fileHandle.close()
      fileHandle = undefined
      await rename(temporaryPath, finalPath)
      temporaryPath = undefined
      await directory.handle.sync()
    } catch {
      throw new Error('wireguard-transaction-journal-update-failed')
    } finally {
      if (fileHandle) {
        try { await fileHandle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
      if (temporaryPath) {
        try { await unlink(temporaryPath) } catch { /* Best-effort temporary-file cleanup. */ }
      }
      if (directory) {
        try { await directory.handle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
    }
  }

  async load(transactionId: string): Promise<WireGuardTransaction | null> {
    let directory: JournalDirectory | undefined
    let fileHandle: FileHandle | undefined
    try {
      if (typeof transactionId !== 'string' || !UUID_PATTERN.test(transactionId)) {
        throw new Error('invalid-transaction-id')
      }
      directory = await this.openJournalDirectory()
      const path = join(directory.path, `${transactionId}.json`)
      try {
        fileHandle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return null
        throw error
      }

      const stat = await fileHandle.stat()
      assertJournalFile(stat, directory.uid, directory.gid)
      if (stat.size < 1 || stat.size > MAX_JOURNAL_BYTES) throw new Error('invalid-journal-size')
      const contents = await fileHandle.readFile()
      if (contents.length !== stat.size) throw new Error('invalid-journal-size')
      const parsed = parseWireGuardTransaction(JSON.parse(contents.toString('utf8')))
      if (parsed.transactionId !== transactionId) throw new Error('journal-id-mismatch')
      return parsed
    } catch {
      throw new Error('wireguard-transaction-journal-read-failed')
    } finally {
      if (fileHandle) {
        try { await fileHandle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
      if (directory) {
        try { await directory.handle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
    }
  }

  async list(): Promise<WireGuardTransaction[]> {
    let directory: JournalDirectory | undefined
    try {
      directory = await this.openJournalDirectory()
      const entries = await readdir(directory.path)
      const transactions: WireGuardTransaction[] = []

      for (const entry of entries) {
        if (entry.startsWith('.tmp-')) continue
        const match = /^([0-9a-f-]{36})\.json$/.exec(entry)
        if (!match || !UUID_PATTERN.test(match[1]!)) throw new Error('unexpected-journal-entry')
        const transaction = await this.load(match[1]!)
        if (!transaction) throw new Error('missing-journal-entry')
        transactions.push(transaction)
      }

      return transactions.sort((a, b) => a.createdAtMonotonicMs - b.createdAtMonotonicMs)
    } catch {
      throw new Error('wireguard-transaction-journal-list-failed')
    } finally {
      if (directory) {
        try { await directory.handle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
    }
  }

  async findActive(): Promise<WireGuardTransaction | null> {
    const active = (await this.list()).filter(hasActiveWireGuardTransaction)
    if (active.length > 1) throw new Error('multiple-active-wireguard-transactions')
    return active[0] ?? null
  }

  async removeTerminal(transactionId: string): Promise<boolean> {
    return withJournalMutation(() => this.removeTerminalUnlocked(transactionId))
  }

  private async removeTerminalUnlocked(transactionId: string): Promise<boolean> {
    let directory: JournalDirectory | undefined
    try {
      const transaction = await this.load(transactionId)
      if (!transaction) return false
      if (hasActiveWireGuardTransaction(transaction)) throw new Error('active-transaction-cannot-be-removed')

      directory = await this.openJournalDirectory()
      const path = join(directory.path, `${transactionId}.json`)
      const stat = await lstat(path)
      assertJournalFile(stat, directory.uid, directory.gid)
      await unlink(path)
      await directory.handle.sync()
      return true
    } catch {
      throw new Error('wireguard-transaction-journal-remove-failed')
    } finally {
      if (directory) {
        try { await directory.handle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
    }
  }
}
