import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12
const AUTH_TAG_LENGTH = 16
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function decodeKey(value: string, label: string): Buffer {
  const key = Buffer.from(value, 'base64')
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value) || key.length !== 32 || key.toString('base64') !== value) throw new Error(label + ' must be a base64-encoded 32-byte key.')
  return key
}

function decodeStoredBase64(value: string, label: string): Buffer {
  const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
  if (typeof value !== 'string' || value.length === 0 || !base64Pattern.test(value)) {
    throw new Error('Stored encrypted credential has an invalid format (' + label + ').')
  }
  const decoded = Buffer.from(value, 'base64')
  if (decoded.toString('base64') !== value) {
    throw new Error('Stored encrypted credential has an invalid format (' + label + ').')
  }
  return decoded
}

function getKeyring(): Record<string, Buffer> {
  const keys: Record<string, Buffer> = Object.create(null) as Record<string, Buffer>
  const legacy = process.env.PROXOS_ENCRYPTION_KEY
  if (legacy) keys.legacy = decodeKey(legacy, 'PROXOS_ENCRYPTION_KEY')

  const raw = process.env.PROXOS_ENCRYPTION_KEYRING_JSON
  if (raw) {
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch {
      throw new Error('PROXOS_ENCRYPTION_KEYRING_JSON must be valid JSON.')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('PROXOS_ENCRYPTION_KEYRING_JSON must be an object of key IDs to base64 keys.')
    }
    for (const [keyId, encoded] of Object.entries(parsed)) {
      if (!KEY_ID_PATTERN.test(keyId) || typeof encoded !== 'string') {
        throw new Error('PROXOS_ENCRYPTION_KEYRING_JSON contains an invalid key entry.')
      }
      const decoded = decodeKey(encoded, 'Encryption key ' + keyId)
      if (keys[keyId] && !keys[keyId]!.equals(decoded)) {
        throw new Error('Legacy encryption key conflicts with the configured keyring.')
      }
      keys[keyId] = decoded
    }
  }
  return keys
}

function getActiveKey() {
  const keyId = process.env.PROXOS_ENCRYPTION_ACTIVE_KEY_ID || 'legacy'
  if (!KEY_ID_PATTERN.test(keyId)) throw new Error('PROXOS_ENCRYPTION_ACTIVE_KEY_ID is invalid.')
  const key = getKeyring()[keyId]
  if (!key) throw new Error('The active ProxOS encryption key is not configured.')
  return { keyId, key }
}

export interface EncryptedValue {
  ciphertext: string
  iv: string
  authTag: string
}

export function encryptSecret(plaintext: string): EncryptedValue {
  if (!plaintext) throw new Error('Cannot encrypt an empty secret.')

  const { keyId, key } = getActiveKey()
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv(ALGORITHM, key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])

  return {
    ciphertext: keyId + ':' + ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
  }
}

export function decryptSecret(value: EncryptedValue): string {
  const separator = value.ciphertext.indexOf(':')
  if (separator === 0) throw new Error('Stored encrypted credential has an invalid key ID.')
  const hasKeyPrefix = separator > 0
  const prefixedKeyId = hasKeyPrefix ? value.ciphertext.slice(0, separator) : ''
  if (hasKeyPrefix && !KEY_ID_PATTERN.test(prefixedKeyId)) throw new Error('Stored encrypted credential has an invalid key ID.')
  const keyId = hasKeyPrefix ? prefixedKeyId : 'legacy'
  const encodedCiphertext = hasKeyPrefix ? value.ciphertext.slice(separator + 1) : value.ciphertext
  const key = getKeyring()[keyId]
  if (!key) throw new Error('The encryption key required by this stored credential is unavailable.')

  const iv = decodeStoredBase64(value.iv, 'IV')
  const authTag = decodeStoredBase64(value.authTag, 'authentication tag')
  const ciphertext = decodeStoredBase64(encodedCiphertext, 'ciphertext')
  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH || ciphertext.length === 0) {
    throw new Error('Stored encrypted credential has an invalid format.')
  }

  const decipher = createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}
