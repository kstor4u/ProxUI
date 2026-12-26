import { mkdtemp, mkdir, readFile, writeFile, readdir, lstat, chmod, symlink, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { WireGuardCredentialStore } from './wireguard-credential-store.js'

async function createStateDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'proxui-wireguard-store-'))
  await chmod(path, 0o700)
  return path
}

function keyPair(fill: number) {
  const privateKey = Buffer.alloc(32, fill)
  privateKey[0] = privateKey[0]! & 248
  privateKey[31] = (privateKey[31]! & 127) | 64
  return { privateKey, publicKey: Buffer.alloc(32, fill ^ 0xff) }
}

describe('WireGuardCredentialStore', () => {
  it('stores raw private bytes with restrictive ownership and returns only an opaque ID and public key', async () => {
    const stateDirectory = await createStateDirectory()
    const pair = keyPair(0x5a)
    try {
      const result = await new WireGuardCredentialStore({ stateDirectory }).store(pair)
      const credentialDirectory = join(stateDirectory, 'credentials')
      const filename = `wg-${result.identityId}.key`
      const filePath = join(credentialDirectory, filename)
      const stat = await lstat(filePath)
      const files = await readdir(credentialDirectory)

      expect(result).toEqual({ identityId: expect.any(String), publicKey: pair.publicKey.toString('base64') })
      expect(Object.keys(result).sort()).toEqual(['identityId', 'publicKey'])
      expect(stat.mode & 0o777).toBe(0o600)
      expect(stat.uid).toBe(process.getuid?.())
      expect(stat.gid).toBe(process.getgid?.())
      expect(await readFile(filePath)).toEqual(Buffer.alloc(32, 0x5a).map((value, index) => {
        if (index === 0) return value & 248
        if (index === 31) return (value & 127) | 64
        return value
      }))
      expect(files).toEqual([filename])
      expect(pair.privateKey).toEqual(Buffer.alloc(32))
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('creates the credentials directory with mode 0700', async () => {
    const stateDirectory = await createStateDirectory()
    const pair = keyPair(0x33)
    try {
      await new WireGuardCredentialStore({ stateDirectory }).store(pair)
      const stat = await lstat(join(stateDirectory, 'credentials'))
      expect(stat.mode & 0o777).toBe(0o700)
      expect(stat.uid).toBe(process.getuid?.())
      expect(stat.gid).toBe(process.getgid?.())
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('rejects a symlinked credentials directory without writing outside the state directory', async () => {
    const stateDirectory = await createStateDirectory()
    const outside = await mkdtemp(join(tmpdir(), 'proxui-wireguard-outside-'))
    const pair = keyPair(0x44)
    try {
      await symlink(outside, join(stateDirectory, 'credentials'))
      await expect(new WireGuardCredentialStore({ stateDirectory }).store(pair)).rejects.toThrow(
        'wireguard-credential-store-failed',
      )
      expect(await readdir(outside)).toEqual([])
      expect(pair.privateKey).toEqual(Buffer.alloc(32))
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('rejects a symlinked parent component in the credential path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'proxui-wireguard-parent-'))
    const target = join(root, 'target')
    const alias = join(root, 'alias')
    const stateDirectory = join(target, 'state')
    const pair = keyPair(0x43)
    try {
      await mkdir(target, { mode: 0o700 })
      await mkdir(stateDirectory, { mode: 0o700 })
      await chmod(stateDirectory, 0o700)
      await symlink(target, alias)
      await expect(new WireGuardCredentialStore({ stateDirectory: join(alias, 'state') }).store(pair)).rejects.toThrow(
        'wireguard-credential-store-failed',
      )
      expect(pair.privateKey).toEqual(Buffer.alloc(32))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects a state directory with permissive permissions', async () => {
    const stateDirectory = await createStateDirectory()
    const pair = keyPair(0x45)
    try {
      await chmod(stateDirectory, 0o755)
      await expect(new WireGuardCredentialStore({ stateDirectory }).store(pair)).rejects.toThrow(
        'wireguard-credential-store-failed',
      )
      expect(pair.privateKey).toEqual(Buffer.alloc(32))
    } finally {
      await chmod(stateDirectory, 0o700)
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('rejects an unclamped private key and clears it', async () => {
    const stateDirectory = await createStateDirectory()
    const pair = keyPair(0x46)
    pair.privateKey[0] = 0xff
    try {
      await expect(new WireGuardCredentialStore({ stateDirectory }).store(pair)).rejects.toThrow(
        'wireguard-credential-store-failed',
      )
      expect(pair.privateKey).toEqual(Buffer.alloc(32))
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('never overwrites an existing identity when the generated ID collides', async () => {
    const stateDirectory = await createStateDirectory()
    const createIdentityId = vi.fn(() => '123e4567-e89b-42d3-a456-426614174000')
    const store = new WireGuardCredentialStore({ stateDirectory, identityId: createIdentityId })
    const first = keyPair(0x51)
    const second = keyPair(0x62)
    try {
      const result = await store.store(first)
      await expect(store.store(second)).rejects.toThrow('wireguard-credential-store-failed')
      const saved = await readFile(join(stateDirectory, 'credentials', `wg-${result.identityId}.key`))
      expect(saved).toEqual(Buffer.alloc(32, 0x51).map((value, index) => {
        if (index === 0) return value & 248
        if (index === 31) return (value & 127) | 64
        return value
      }))
      expect(second.privateKey).toEqual(Buffer.alloc(32))
      expect((await readdir(join(stateDirectory, 'credentials'))).filter(name => name.startsWith('.tmp-'))).toEqual([])
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('refuses to replace a symlink at the final credential name', async () => {
    const stateDirectory = await createStateDirectory()
    const outside = await mkdtemp(join(tmpdir(), 'proxui-wireguard-target-'))
    const identityId = '123e4567-e89b-42d3-a456-426614174000'
    const pair = keyPair(0x73)
    try {
      const credentialDirectory = join(stateDirectory, 'credentials')
      await mkdir(credentialDirectory, { mode: 0o700 })
      const target = join(outside, 'target')
      await writeFile(target, 'untouched')
      await symlink(target, join(credentialDirectory, `wg-${identityId}.key`))
      const store = new WireGuardCredentialStore({ stateDirectory, identityId: () => identityId })
      await expect(store.store(pair)).rejects.toThrow('wireguard-credential-store-failed')
      expect(await readFile(target, 'utf8')).toBe('untouched')
      expect(pair.privateKey).toEqual(Buffer.alloc(32))
      expect((await readdir(credentialDirectory)).filter(name => name.startsWith('.tmp-'))).toEqual([])
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })


  it('lends private bytes only inside a callback and clears them before resolving', async () => {
    const stateDirectory = await createStateDirectory()
    const identityId = '123e4567-e89b-42d3-a456-426614174000'
    const store = new WireGuardCredentialStore({ stateDirectory, identityId: () => identityId })
    const pair = keyPair(0x35)
    let lentBuffer: Buffer | undefined
    let observed: Buffer | undefined
    try {
      await store.store(pair)
      const result = await store.withPrivateKey(identityId, (privateKey) => {
        lentBuffer = privateKey
        observed = Buffer.from(privateKey)
      })
      expect(result).toBeUndefined()
      const expected = Buffer.alloc(32, 0x35)
      expected[0] = expected[0]! & 248
      expected[31] = (expected[31]! & 127) | 64
      expect(observed).toEqual(expected)
      expect(lentBuffer).toEqual(Buffer.alloc(32))
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('clears private bytes when the consuming callback fails and sanitizes its error', async () => {
    const stateDirectory = await createStateDirectory()
    const identityId = '123e4567-e89b-42d3-a456-426614174001'
    const store = new WireGuardCredentialStore({ stateDirectory, identityId: () => identityId })
    const pair = keyPair(0x36)
    let lentBuffer: Buffer | undefined
    try {
      await store.store(pair)
      await expect(store.withPrivateKey(identityId, (privateKey) => {
        lentBuffer = privateKey
        throw new Error('private key operation detail')
      })).rejects.toThrow('wireguard-credential-read-failed')
      expect(lentBuffer).toEqual(Buffer.alloc(32))
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('rejects invalid identity identifiers before resolving a credential path', async () => {
    const stateDirectory = await createStateDirectory()
    const store = new WireGuardCredentialStore({ stateDirectory })
    try {
      await expect(store.withPrivateKey('../outside', () => undefined)).rejects.toThrow(
        'wireguard-credential-read-failed',
      )
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })

  it('rejects a symlinked credential file when reading private bytes', async () => {
    const stateDirectory = await createStateDirectory()
    const outside = await mkdtemp(join(tmpdir(), 'proxui-wireguard-read-target-'))
    const identityId = '123e4567-e89b-42d3-a456-426614174002'
    const store = new WireGuardCredentialStore({ stateDirectory, identityId: () => identityId })
    const pair = keyPair(0x37)
    try {
      await store.store(pair)
      const credentialPath = join(stateDirectory, 'credentials', `wg-${identityId}.key`)
      await unlink(credentialPath)
      const target = join(outside, 'target')
      await writeFile(target, Buffer.alloc(32, 0x37))
      await symlink(target, credentialPath)
      await expect(store.withPrivateKey(identityId, () => undefined)).rejects.toThrow(
        'wireguard-credential-read-failed',
      )
      expect(await readFile(target)).toEqual(Buffer.alloc(32, 0x37))
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('rejects a symlinked state directory', async () => {
    const stateDirectory = await createStateDirectory()
    const symlinkPath = join(stateDirectory, 'state-link')
    const pair = keyPair(0x71)
    try {
      await symlink(stateDirectory, symlinkPath)
      await expect(new WireGuardCredentialStore({ stateDirectory: symlinkPath }).store(pair)).rejects.toThrow(
        'wireguard-credential-store-failed',
      )
      expect(pair.privateKey).toEqual(Buffer.alloc(32))
    } finally {
      await rm(stateDirectory, { recursive: true, force: true })
    }
  })
})
