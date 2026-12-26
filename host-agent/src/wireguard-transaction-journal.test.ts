import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createWireGuardTransaction } from './wireguard-transaction.js'
import { WireGuardTransactionJournal } from './wireguard-transaction-journal.js'

const BOOT_ID = '123e4567-e89b-42d3-a456-426614174000'
const TRANSACTION_ID = '123e4567-e89b-42d3-a456-426614174001'
const PROFILE_UUID = '123e4567-e89b-42d3-a456-426614174002'

async function createStateDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'proxui-wireguard-journal-'))
  await chmod(path, 0o700)
  return path
}

function transaction() {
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

describe('WireGuardTransactionJournal', () => {
  it('creates and loads a private, strict journal file', async () => {
    const stateDirectory = await createStateDirectory()
    const journal = new WireGuardTransactionJournal({ stateDirectory })
    const entry = transaction()
    try {
      await journal.create(entry)
      const loaded = await journal.load(TRANSACTION_ID)
      const path = join(stateDirectory, 'transactions', `${TRANSACTION_ID}.json`)
      const stat = await lstat(path)
      const content = JSON.parse(await readFile(path, 'utf8'))

      expect(loaded).toEqual(entry)
      expect(stat.mode & 0o777).toBe(0o600)
      expect(stat.uid).toBe(process.getuid?.())
      expect(stat.gid).toBe(process.getgid?.())
      expect(content).not.toHaveProperty('privateKey')
      expect(content).not.toHaveProperty('presharedKey')
      expect(await journal.load('123e4567-e89b-42d3-a456-426614174099')).toBeNull()
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('creates the journal directory with mode 0700 and service ownership', async () => {
    const stateDirectory = await createStateDirectory()
    const journal = new WireGuardTransactionJournal({ stateDirectory })
    try {
      await journal.create(transaction())
      const stat = await lstat(join(stateDirectory, 'transactions'))
      expect(stat.mode & 0o777).toBe(0o700)
      expect(stat.uid).toBe(process.getuid?.())
      expect(stat.gid).toBe(process.getgid?.())
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('creates a journal entry without replacing an existing transaction', async () => {
    const stateDirectory = await createStateDirectory()
    const journal = new WireGuardTransactionJournal({ stateDirectory })
    const entry = transaction()
    try {
      await journal.create(entry)
      await journal.transition(TRANSACTION_ID, 'activating', 11_000)
      await journal.transition(TRANSACTION_ID, 'awaiting_confirmation', 12_000, { postconditionsVerified: true })
      const committed = await journal.transition(TRANSACTION_ID, 'committed', 13_000, { confirmationReceived: true, postconditionsVerified: true })
      await expect(journal.create(entry)).rejects.toThrow('wireguard-transaction-journal-create-failed')
      expect(await journal.load(TRANSACTION_ID)).toEqual(committed)
      expect((await readdir(join(stateDirectory, 'transactions'))).filter(name => name.startsWith('.tmp-'))).toEqual([])
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('updates state atomically without allowing immutable fields or deadline to change', async () => {
    const stateDirectory = await createStateDirectory()
    const journal = new WireGuardTransactionJournal({ stateDirectory })
    const entry = transaction()
    try {
      await journal.create(entry)
      const activating = await journal.transition(TRANSACTION_ID, 'activating', 11_000)
      await expect(journal.transition(TRANSACTION_ID, 'committed', 12_000, { confirmationReceived: true, postconditionsVerified: true })).rejects.toThrow(
        'wireguard-transaction-journal-transition-failed',
      )
      const awaiting = await journal.transition(TRANSACTION_ID, 'awaiting_confirmation', 12_000, { postconditionsVerified: true })
      expect(await journal.load(TRANSACTION_ID)).toEqual(awaiting)
      const committed = await journal.transition(TRANSACTION_ID, 'committed', 13_000, { confirmationReceived: true, postconditionsVerified: true })
      expect(committed.deadlineMonotonicMs).toBe(entry.deadlineMonotonicMs)
      expect(await journal.load(TRANSACTION_ID)).toEqual(committed)
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('lists transactions and rejects more than one active transaction', async () => {
    const stateDirectory = await createStateDirectory()
    const journal = new WireGuardTransactionJournal({ stateDirectory })
    try {
      const second = createWireGuardTransaction({
        transactionId: '123e4567-e89b-42d3-a456-426614174003',
        profileUuid: '123e4567-e89b-42d3-a456-426614174004',
        interfaceName: 'wg-proxui1',
        checkpointPath: '/org/freedesktop/NetworkManager/Checkpoint/13',
        devicePaths: ['/org/freedesktop/NetworkManager/Devices/3'],
        bootId: BOOT_ID,
        nowMonotonicMs: 20_000,
      })
      const results = await Promise.allSettled([journal.create(transaction()), journal.create(second)])
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
      expect(await journal.list()).toHaveLength(1)
      expect(await journal.findActive()).not.toBeNull()
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('refuses to remove an active transaction and removes a terminal one', async () => {
    const stateDirectory = await createStateDirectory()
    const journal = new WireGuardTransactionJournal({ stateDirectory })
    const entry = transaction()
    try {
      await journal.create(entry)
      await expect(journal.removeTerminal(TRANSACTION_ID)).rejects.toThrow(
        'wireguard-transaction-journal-remove-failed',
      )

      await journal.transition(TRANSACTION_ID, 'activating', 11_000)
      await journal.transition(TRANSACTION_ID, 'awaiting_confirmation', 12_000, { postconditionsVerified: true })
      await journal.transition(TRANSACTION_ID, 'committed', 13_000, { confirmationReceived: true, postconditionsVerified: true })
      expect(await journal.removeTerminal(TRANSACTION_ID)).toBe(true)
      expect(await journal.load(TRANSACTION_ID)).toBeNull()
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('rejects symlinked journal directories and symlinked journal files', async () => {
    const stateDirectory = await createStateDirectory()
    const outside = await mkdtemp(join(tmpdir(), 'proxui-wireguard-journal-outside-'))
    const journal = new WireGuardTransactionJournal({ stateDirectory })
    const entry = transaction()
    try {
      await symlink(outside, join(stateDirectory, 'transactions'))
      await expect(journal.create(entry)).rejects.toThrow('wireguard-transaction-journal-create-failed')
      await rm(join(stateDirectory, 'transactions'), { force: true })
      await mkdir(join(stateDirectory, 'transactions'), { mode: 0o700 })
      await chmod(join(stateDirectory, 'transactions'), 0o700)
      await writeFile(join(outside, 'target'), 'outside-journal')
      await symlink(join(outside, 'target'), join(stateDirectory, 'transactions', `${TRANSACTION_ID}.json`))
      await expect(journal.load(TRANSACTION_ID)).rejects.toThrow('wireguard-transaction-journal-read-failed')
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('rejects corrupt and secret-bearing journal content', async () => {
    const stateDirectory = await createStateDirectory()
    const journal = new WireGuardTransactionJournal({ stateDirectory })
    try {
      await mkdir(join(stateDirectory, 'transactions'), { mode: 0o700 })
      const path = join(stateDirectory, 'transactions', `${TRANSACTION_ID}.json`)
      await writeFile(path, JSON.stringify({ ...transaction(), privateKey: 'secret' }), { mode: 0o600 })
      await expect(journal.load(TRANSACTION_ID)).rejects.toThrow('wireguard-transaction-journal-read-failed')
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })
})
