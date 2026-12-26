import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, unlink, type FileHandle } from 'node:fs/promises'
import { join, parse, resolve, sep } from 'node:path'

const DEFAULT_STATE_DIRECTORY = '/var/lib/proxos-network-agent'
const CREDENTIAL_DIRECTORY = 'credentials'
const PRIVATE_KEY_BYTES = 32
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export interface WireGuardCredentialInput {
  privateKey: Buffer
  publicKey: Buffer
}

export interface StoredWireGuardIdentity {
  identityId: string
  publicKey: string
}

interface CredentialStoreOptions {
  /** Internal test seam. Production callers must use the fixed default state directory. */
  stateDirectory?: string
  /** Internal test seam for deterministic no-clobber tests. */
  identityId?: () => string
}

function currentOwner(): { uid: number; gid: number } {
  if (typeof process.getuid !== 'function' || typeof process.getgid !== 'function') {
    throw new Error('unsupported-platform')
  }
  return { uid: process.getuid(), gid: process.getgid() }
}

async function assertNoSymlinkPathComponents(path: string): Promise<void> {
  const absolutePath = resolve(path)
  const root = parse(absolutePath).root
  let current = root
  for (const component of absolutePath.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, component)
    const stat = await lstat(current)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('unsafe-credential-path')
  }
}

function assertDirectory(stat: Awaited<ReturnType<typeof lstat>>, uid: number, gid: number): void {
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || stat.gid !== gid || (Number(stat.mode) & 0o777) !== 0o700) {
    throw new Error('unsafe-credential-directory')
  }
}

function assertCredentialFile(stat: Awaited<ReturnType<FileHandle['stat']>>, uid: number, gid: number): void {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== uid || stat.gid !== gid || (Number(stat.mode) & 0o777) !== 0o600) {
    throw new Error('unsafe-credential-file')
  }
}

/**
 * Stores WireGuard private keys beneath a fixed service-owned state directory.
 * The private key is consumed and cleared on both success and failure.
 */
export class WireGuardCredentialStore {
  private readonly stateDirectory: string
  private readonly createIdentityId: () => string

  constructor(options: CredentialStoreOptions = {}) {
    this.stateDirectory = resolve(options.stateDirectory ?? DEFAULT_STATE_DIRECTORY)
    this.createIdentityId = options.identityId ?? randomUUID
  }

  async store(pair: WireGuardCredentialInput): Promise<StoredWireGuardIdentity> {
    const privateKey = pair?.privateKey
    let directoryHandle: FileHandle | undefined
    let fileHandle: FileHandle | undefined
    let temporaryPath: string | undefined
    let publishedPath: string | undefined

    try {
      const owner = currentOwner()
      if (!Buffer.isBuffer(privateKey) || privateKey.length !== PRIVATE_KEY_BYTES
        || !Buffer.isBuffer(pair.publicKey) || pair.publicKey.length !== PRIVATE_KEY_BYTES
        || (privateKey[0]! & 7) !== 0 || (privateKey[31]! & 128) !== 0 || (privateKey[31]! & 64) !== 64) {
        throw new Error('invalid-wireguard-key-pair')
      }

      await assertNoSymlinkPathComponents(this.stateDirectory)
      const stateStat = await lstat(this.stateDirectory)
      assertDirectory(stateStat, owner.uid, owner.gid)

      const credentialDirectory = join(this.stateDirectory, CREDENTIAL_DIRECTORY)
      let created = false
      try {
        await mkdir(credentialDirectory, { mode: 0o700 })
        created = true
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST') throw error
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

      await assertNoSymlinkPathComponents(credentialDirectory)
      const directoryStat = await lstat(credentialDirectory)
      assertDirectory(directoryStat, owner.uid, owner.gid)
      directoryHandle = await open(credentialDirectory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
      assertDirectory(await directoryHandle.stat(), owner.uid, owner.gid)

      const identityId = this.createIdentityId()
      if (!UUID_PATTERN.test(identityId)) throw new Error('invalid-identity-id')

      const filename = `wg-${identityId}.key`
      const finalPath = join(credentialDirectory, filename)
      temporaryPath = join(credentialDirectory, `.tmp-${randomUUID()}`)

      fileHandle = await open(
        temporaryPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      )
      assertCredentialFile(await fileHandle.stat(), owner.uid, owner.gid)
      await fileHandle.writeFile(privateKey)
      const writtenStat = await fileHandle.stat()
      assertCredentialFile(writtenStat, owner.uid, owner.gid)
      if (writtenStat.size !== PRIVATE_KEY_BYTES) throw new Error('invalid-credential-size')
      await fileHandle.sync()
      await fileHandle.close()
      fileHandle = undefined

      // link() is atomic and fails with EEXIST instead of replacing an identity.
      await link(temporaryPath, finalPath)
      publishedPath = finalPath
      await unlink(temporaryPath)
      temporaryPath = undefined
      await directoryHandle.sync()

      return { identityId, publicKey: pair.publicKey.toString('base64') }
    } catch {
      if (publishedPath) {
        try { await unlink(publishedPath) } catch { /* Best-effort cleanup after a failed publish. */ }
        if (directoryHandle) {
          try { await directoryHandle.sync() } catch { /* Preserve the original generic failure. */ }
        }
      }
      throw new Error('wireguard-credential-store-failed')
    } finally {
      if (fileHandle) {
        try { await fileHandle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
      if (temporaryPath) {
        try { await unlink(temporaryPath) } catch { /* Best-effort temporary-file cleanup. */ }
      }
      if (directoryHandle) {
        try { await directoryHandle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
      if (Buffer.isBuffer(privateKey)) privateKey.fill(0)
    }
  }


  /**
   * Temporarily lends private bytes to an internal host-agent operation.
   * The callback must not retain the buffer; it is cleared before this method resolves.
   * No value is returned from the callback, preventing accidental secret return paths.
   */
  async withPrivateKey(identityId: string, operation: (privateKey: Buffer) => void | Promise<void>): Promise<void> {
    let directoryHandle: FileHandle | undefined
    let fileHandle: FileHandle | undefined
    let privateKey: Buffer | undefined

    try {
      if (!UUID_PATTERN.test(identityId)) throw new Error('invalid-identity-id')
      const owner = currentOwner()
      await assertNoSymlinkPathComponents(this.stateDirectory)
      assertDirectory(await lstat(this.stateDirectory), owner.uid, owner.gid)

      const credentialDirectory = join(this.stateDirectory, CREDENTIAL_DIRECTORY)
      await assertNoSymlinkPathComponents(credentialDirectory)
      assertDirectory(await lstat(credentialDirectory), owner.uid, owner.gid)
      directoryHandle = await open(credentialDirectory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
      assertDirectory(await directoryHandle.stat(), owner.uid, owner.gid)

      const credentialPath = join(credentialDirectory, `wg-${identityId}.key`)
      fileHandle = await open(credentialPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const fileStat = await fileHandle.stat()
      assertCredentialFile(fileStat, owner.uid, owner.gid)
      if (fileStat.size !== PRIVATE_KEY_BYTES) throw new Error('invalid-credential-size')

      privateKey = await fileHandle.readFile()
      if (privateKey.length !== PRIVATE_KEY_BYTES
        || (privateKey[0]! & 7) !== 0 || (privateKey[31]! & 128) !== 0 || (privateKey[31]! & 64) !== 64) {
        throw new Error('invalid-wireguard-credential')
      }

      await operation(privateKey)
    } catch {
      throw new Error('wireguard-credential-read-failed')
    } finally {
      privateKey?.fill(0)
      if (fileHandle) {
        try { await fileHandle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
      if (directoryHandle) {
        try { await directoryHandle.close() } catch { /* Best-effort descriptor cleanup. */ }
      }
    }
  }

  /** Test-only inspection helper is intentionally not exposed; callers receive no file paths. */
  static readonly defaultStateDirectory = DEFAULT_STATE_DIRECTORY
}
