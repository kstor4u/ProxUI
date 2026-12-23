import { afterEach, describe, expect, it } from 'vitest'
import { decryptSecret, encryptSecret } from './crypto.js'

const originalKey = process.env.PROXOS_ENCRYPTION_KEY
const originalKeyring = process.env.PROXOS_ENCRYPTION_KEYRING_JSON
const originalActiveKeyId = process.env.PROXOS_ENCRYPTION_ACTIVE_KEY_ID

afterEach(() => {
  if (originalKey === undefined) delete process.env.PROXOS_ENCRYPTION_KEY
  else process.env.PROXOS_ENCRYPTION_KEY = originalKey
  if (originalKeyring === undefined) delete process.env.PROXOS_ENCRYPTION_KEYRING_JSON
  else process.env.PROXOS_ENCRYPTION_KEYRING_JSON = originalKeyring
  if (originalActiveKeyId === undefined) delete process.env.PROXOS_ENCRYPTION_ACTIVE_KEY_ID
  else process.env.PROXOS_ENCRYPTION_ACTIVE_KEY_ID = originalActiveKeyId
})

describe('credential encryption', () => {
  it('encrypts and decrypts a secret without storing plaintext', () => {
    process.env.PROXOS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')
    const secret = 'PVEV1!example-token-secret'
    const encrypted = encryptSecret(secret)

    expect(encrypted.ciphertext).not.toContain(secret)
    expect(decryptSecret(encrypted)).toBe(secret)
  })

  it('rejects tampered ciphertext', () => {
    process.env.PROXOS_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64')
    const encrypted = encryptSecret('sensitive-token')
    const tampered = { ...encrypted, ciphertext: Buffer.from('tampered').toString('base64') }

    expect(() => decryptSecret(tampered)).toThrow()
  })

  it('decrypts legacy ciphertext and uses the active versioned key for new values', () => {
    const legacy = Buffer.alloc(32, 3).toString('base64')
    const next = Buffer.alloc(32, 4).toString('base64')
    process.env.PROXOS_ENCRYPTION_KEY = legacy
    delete process.env.PROXOS_ENCRYPTION_KEYRING_JSON
    delete process.env.PROXOS_ENCRYPTION_ACTIVE_KEY_ID
    const oldValue = encryptSecret('legacy-value')
    expect(oldValue.ciphertext.startsWith('legacy:')).toBe(true)
    const legacyStoredValue = { ...oldValue, ciphertext: oldValue.ciphertext.slice('legacy:'.length) }

    process.env.PROXOS_ENCRYPTION_KEYRING_JSON = JSON.stringify({ legacy, v2: next })
    process.env.PROXOS_ENCRYPTION_ACTIVE_KEY_ID = 'v2'
    const newValue = encryptSecret('rotated-value')
    expect(newValue.ciphertext.startsWith('v2:')).toBe(true)
    expect(decryptSecret(oldValue)).toBe('legacy-value')
    expect(decryptSecret(legacyStoredValue)).toBe('legacy-value')
    expect(decryptSecret(newValue)).toBe('rotated-value')
  })

  it('rejects malformed key ID prefixes instead of treating them as legacy ciphertext', () => {
    process.env.PROXOS_ENCRYPTION_KEY = Buffer.alloc(32, 6).toString('base64')
    expect(() => decryptSecret({
      ciphertext: 'invalid key:YWJj',
      iv: Buffer.alloc(12).toString('base64'),
      authTag: Buffer.alloc(16).toString('base64'),
    })).toThrow(/invalid key ID/)
  })

  it('rejects a ciphertext whose key ID is unavailable', () => {
    process.env.PROXOS_ENCRYPTION_KEYRING_JSON = JSON.stringify({ v2: Buffer.alloc(32, 5).toString('base64') })
    delete process.env.PROXOS_ENCRYPTION_KEY
    expect(() => decryptSecret({ ciphertext: 'missing:YWJj', iv: Buffer.alloc(12).toString('base64'), authTag: Buffer.alloc(16).toString('base64') })).toThrow(/key required/)
  })

  it('rejects malformed keyring JSON and invalid key IDs', () => {
    delete process.env.PROXOS_ENCRYPTION_KEY
    process.env.PROXOS_ENCRYPTION_KEYRING_JSON = '{not-json'
    expect(() => encryptSecret('secret')).toThrow(/valid JSON/)
    process.env.PROXOS_ENCRYPTION_KEYRING_JSON = JSON.stringify({ 'bad key id': Buffer.alloc(32, 1).toString('base64') })
    expect(() => encryptSecret('secret')).toThrow(/invalid key entry/)
  })

  it('rejects conflicting legacy and keyring definitions', () => {
    process.env.PROXOS_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64')
    process.env.PROXOS_ENCRYPTION_KEYRING_JSON = JSON.stringify({ legacy: Buffer.alloc(32, 2).toString('base64') })
    expect(() => encryptSecret('secret')).toThrow(/conflicts with the configured keyring/)
  })

  it('handles valid key IDs that collide with Object prototype properties', () => {
    delete process.env.PROXOS_ENCRYPTION_KEY
    process.env.PROXOS_ENCRYPTION_KEYRING_JSON = JSON.stringify({ constructor: Buffer.alloc(32, 8).toString('base64') })
    process.env.PROXOS_ENCRYPTION_ACTIVE_KEY_ID = 'constructor'
    const encrypted = encryptSecret('prototype-safe')
    expect(decryptSecret(encrypted)).toBe('prototype-safe')
  })

  it('rejects an active key ID that is absent from the keyring', () => {
    delete process.env.PROXOS_ENCRYPTION_KEY
    process.env.PROXOS_ENCRYPTION_KEYRING_JSON = JSON.stringify({ v1: Buffer.alloc(32, 2).toString('base64') })
    process.env.PROXOS_ENCRYPTION_ACTIVE_KEY_ID = 'missing'
    expect(() => encryptSecret('secret')).toThrow(/active ProxOS encryption key is not configured/)
  })

  it('rejects a key with the wrong length', () => {
    process.env.PROXOS_ENCRYPTION_KEY = Buffer.alloc(16).toString('base64')
    expect(() => encryptSecret('secret')).toThrow(/32-byte key/)
  })

  it('rejects non-canonical base64 in every stored encrypted component', () => {
    process.env.PROXOS_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString('base64')
    const encrypted = encryptSecret('strict-encoding')

    expect(() => decryptSecret({ ...encrypted, iv: encrypted.iv.slice(0, -2) + '!!' })).toThrow(/invalid format/)
    expect(() => decryptSecret({ ...encrypted, authTag: encrypted.authTag.slice(0, -2) + '!!' })).toThrow(/invalid format/)
    expect(() => decryptSecret({ ...encrypted, ciphertext: 'legacy:!!' })).toThrow(/invalid format/)
  })
})
