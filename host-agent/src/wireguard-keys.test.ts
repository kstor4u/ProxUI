import { describe, expect, it, vi } from 'vitest'
import { generateWireGuardKeyPair } from './wireguard-keys.js'

const RFC7748_ALICE_PRIVATE = Buffer.from(
  '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
  'hex',
)
const RFC7748_ALICE_PUBLIC = '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a'
const CLAMPED_ALICE_PRIVATE = Buffer.from(
  '70076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c6a',
  'hex',
)

describe('generateWireGuardKeyPair', () => {
  it('derives the RFC 7748 Alice public key and stores the WireGuard-clamped private bytes', () => {
    const pair = generateWireGuardKeyPair(() => Buffer.from(RFC7748_ALICE_PRIVATE))

    expect(pair.privateKey).toEqual(CLAMPED_ALICE_PRIVATE)
    expect(pair.publicKey.toString('hex')).toBe(RFC7748_ALICE_PUBLIC)
    expect(pair.privateKey).toHaveLength(32)
    expect(pair.publicKey).toHaveLength(32)
  })

  it('requests fresh 32-byte entropy for every generated identity', () => {
    const randomSource = vi.fn((size: number) => Buffer.alloc(size, 0xa5))

    const first = generateWireGuardKeyPair(randomSource)
    const second = generateWireGuardKeyPair(randomSource)

    expect(randomSource).toHaveBeenCalledTimes(2)
    expect(randomSource).toHaveBeenNthCalledWith(1, 32)
    expect(randomSource).toHaveBeenNthCalledWith(2, 32)
    expect(first.privateKey).not.toBe(second.privateKey)
    expect(first.publicKey).toHaveLength(32)
    expect(second.publicKey).toHaveLength(32)
  })

  it('clamps generated private bytes using the WireGuard tools bit rules', () => {
    const pair = generateWireGuardKeyPair(() => Buffer.alloc(32, 0xff))

    expect(pair.privateKey[0]! & 7).toBe(0)
    expect(pair.privateKey[31]! & 128).toBe(0)
    expect(pair.privateKey[31]! & 64).toBe(64)
  })

  it('rejects malformed CSPRNG output without exposing the underlying error', () => {
    expect(() => generateWireGuardKeyPair(() => Buffer.from('sensitive-random-source-output'))).toThrow(
      'wireguard-key-generation-failed',
    )
  })

  it('clears the mutable private buffer when public-key derivation fails', () => {
    let observedPrivateKey: Buffer | undefined
    const derive = (privateKey: Buffer): Buffer => {
      observedPrivateKey = privateKey
      throw new Error('private derivation detail')
    }

    expect(() => generateWireGuardKeyPair(() => Buffer.alloc(32, 0x5a), derive)).toThrow(
      'wireguard-key-generation-failed',
    )
    expect(observedPrivateKey).toEqual(Buffer.alloc(32))
  })

  it('clears the mutable private buffer when a provider returns malformed public bytes', () => {
    let observedPrivateKey: Buffer | undefined
    const derive = (privateKey: Buffer): Buffer => {
      observedPrivateKey = privateKey
      return Buffer.alloc(31)
    }

    expect(() => generateWireGuardKeyPair(() => Buffer.alloc(32, 0x5a), derive)).toThrow(
      'wireguard-key-generation-failed',
    )
    expect(observedPrivateKey).toEqual(Buffer.alloc(32))
  })

  it('does not expose the original random-source buffer as the mutable stored key', () => {
    const source = Buffer.alloc(32, 0x5a)
    const pair = generateWireGuardKeyPair(() => source)

    expect(pair.privateKey).not.toBe(source)
    expect(source).toEqual(Buffer.alloc(32, 0x5a))
  })
})
