import { describe, expect, it } from 'vitest'
import { isSshPublicKey } from './ssh-public-key.js'

const encodedBlob = Buffer.alloc(32, 7).toString('base64')

describe('isSshPublicKey', () => {
  it('accepts supported OpenSSH key types with an optional comment', () => {
    expect(isSshPublicKey('ssh-ed25519 ' + encodedBlob)).toBe(true)
    expect(isSshPublicKey('ecdsa-sha2-nistp256 ' + encodedBlob + ' office laptop key')).toBe(true)
  })

  it('rejects unsupported types, malformed base64 and authorized_keys options', () => {
    expect(isSshPublicKey('ssh-dss ' + encodedBlob)).toBe(false)
    expect(isSshPublicKey('ssh-ed25519 not-base64!')).toBe(false)
    expect(isSshPublicKey('command="id" ssh-ed25519 ' + encodedBlob)).toBe(false)
  })

  it('rejects multiline and control-character input', () => {
    expect(isSshPublicKey('ssh-ed25519 ' + encodedBlob + '\nssh-ed25519 ' + encodedBlob)).toBe(false)
    expect(isSshPublicKey('ssh-ed25519 ' + encodedBlob + '\u0000')).toBe(false)
  })
})
