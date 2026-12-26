import { createPrivateKey, createPublicKey, randomBytes, type KeyObject } from 'node:crypto'

const PRIVATE_KEY_DER_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
const PUBLIC_KEY_DER_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const WIREGUARD_KEY_BYTES = 32

export interface WireGuardKeyPair {
  /** Mutable secret bytes. The caller must pass these directly to the protected credential store and clear them afterwards. */
  privateKey: Buffer
  /** Raw 32-byte X25519 public key. */
  publicKey: Buffer
}

type RandomSource = (size: number) => Buffer
type PublicKeyDeriver = (privateKey: Buffer) => Buffer

function deriveX25519PublicKey(privateKey: Buffer): Buffer {
  let privateKeyDer: Buffer | undefined
  let privateKeyObject: KeyObject | undefined

  try {
    privateKeyDer = Buffer.concat([PRIVATE_KEY_DER_PREFIX, privateKey])
    privateKeyObject = createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' })
    const publicKeyDer = createPublicKey(privateKeyObject).export({ format: 'der', type: 'spki' })

    if (!Buffer.isBuffer(publicKeyDer)
      || publicKeyDer.length !== PUBLIC_KEY_DER_PREFIX.length + WIREGUARD_KEY_BYTES
      || !publicKeyDer.subarray(0, PUBLIC_KEY_DER_PREFIX.length).equals(PUBLIC_KEY_DER_PREFIX)) {
      throw new Error('invalid-x25519-public-key-encoding')
    }

    return Buffer.from(publicKeyDer.subarray(PUBLIC_KEY_DER_PREFIX.length))
  } catch {
    throw new Error('wireguard-public-key-derivation-failed')
  } finally {
    privateKeyDer?.fill(0)
    privateKeyObject = undefined
  }
}

/**
 * Generate a WireGuard-compatible X25519 key pair.
 *
 * The secret scalar is obtained from Node's CSPRNG and clamped exactly as
 * wireguard-tools does before the private bytes are handed to the credential
 * store. No filesystem, D-Bus, HTTP, logging, or host-network operation occurs.
 */
export function generateWireGuardKeyPair(
  randomSource: RandomSource = randomBytes,
  publicKeyDeriver: PublicKeyDeriver = deriveX25519PublicKey,
): WireGuardKeyPair {
  let privateKey: Buffer | undefined

  try {
    const randomValue = randomSource(WIREGUARD_KEY_BYTES)
    if (!Buffer.isBuffer(randomValue) || randomValue.length !== WIREGUARD_KEY_BYTES) {
      throw new Error('invalid-random-output')
    }

    privateKey = Buffer.from(randomValue)
    privateKey[0] = privateKey[0]! & 248
    privateKey[31] = (privateKey[31]! & 127) | 64

    const publicKey = publicKeyDeriver(privateKey)
    if (!Buffer.isBuffer(publicKey) || publicKey.length !== WIREGUARD_KEY_BYTES) {
      throw new Error('invalid-public-key-output')
    }

    return { privateKey, publicKey: Buffer.from(publicKey) }
  } catch {
    privateKey?.fill(0)
    throw new Error('wireguard-key-generation-failed')
  }
}
