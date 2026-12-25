import { randomUUID } from 'node:crypto'
import { Types } from 'mongoose'
import { ApplicationSecret } from '../models/ApplicationSecret.js'
import { decryptSecret, encryptSecret } from './security/crypto.js'

const secretNamePattern = /^[A-Za-z][A-Za-z0-9._ -]{0,95}$/
const secretRefPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function assertOwner(ownerId: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid secret owner')
}

export async function createApplicationSecret(ownerId: string, name: string, plaintext: string) {
  assertOwner(ownerId)
  if (typeof name !== 'string' || !secretNamePattern.test(name.trim())) throw new Error('Invalid secret name')
  if (typeof plaintext !== 'string' || plaintext.length < 1 || Buffer.byteLength(plaintext, 'utf8') > 16384) {
    throw new Error('Invalid secret value')
  }
  const encrypted = encryptSecret(plaintext)
  const record = await ApplicationSecret.create({
    ownerId,
    secretRef: randomUUID(),
    name: name.trim(),
    ...encrypted,
    revokedAt: null,
  })
  return {
    secretRef: record.secretRef,
    name: record.name,
    createdAt: record.createdAt,
  }
}

/** Metadata only: encrypted fields are never selected or serialized. */
export async function listApplicationSecretMetadata(ownerId: string) {
  assertOwner(ownerId)
  const records = await ApplicationSecret.find({ ownerId, revokedAt: null })
    .select('secretRef name createdAt updatedAt')
    .sort({ name: 1, secretRef: 1 })
    .lean()
  return records.map((record: { secretRef: string; name: string; createdAt?: Date; updatedAt?: Date }) => ({
    secretRef: record.secretRef,
    name: record.name,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }))
}

/** Resolve one owner-scoped reference for an internal adapter boundary; never expose this over HTTP. */
export async function resolveApplicationSecret(ownerId: string, secretRef: string): Promise<string> {
  assertOwner(ownerId)
  if (!secretRefPattern.test(secretRef)) throw new Error('Invalid secret reference')
  const record = await ApplicationSecret.findOne({ ownerId, secretRef, revokedAt: null })
    .select('+ciphertext +iv +authTag')
    .lean()
  if (!record) throw new Error('Secret reference not found')
  return decryptSecret({
    ciphertext: record.ciphertext,
    iv: record.iv,
    authTag: record.authTag,
  })
}

/** Validate references for a plan without decrypting or returning secret material. */
export async function assertApplicationSecretReferencesActive(ownerId: string, secretRefs: string[]) {
  assertOwner(ownerId)
  if (!Array.isArray(secretRefs) || secretRefs.length > 100
    || secretRefs.some((secretRef) => typeof secretRef !== 'string' || !secretRefPattern.test(secretRef))) {
    throw new Error('Invalid secret reference list')
  }
  const uniqueRefs = [...new Set(secretRefs)]
  if (uniqueRefs.length === 0) return
  const active = await ApplicationSecret.find({
    ownerId, secretRef: { $in: uniqueRefs }, revokedAt: null,
  }).select('secretRef').lean()
  if (new Set(active.map((secret: { secretRef: string }) => secret.secretRef)).size !== uniqueRefs.length) {
    throw new Error('Secret reference not found')
  }
}

export async function revokeApplicationSecret(ownerId: string, secretRef: string) {
  assertOwner(ownerId)
  if (!secretRefPattern.test(secretRef)) throw new Error('Invalid secret reference')
  const result = await ApplicationSecret.updateOne(
    { ownerId, secretRef, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  )
  return result.modifiedCount === 1
}


/** Permanently remove encrypted credentials when their owning account is deleted. */
export async function deleteApplicationSecretsForOwner(ownerId: string) {
  assertOwner(ownerId)
  const result = await ApplicationSecret.deleteMany({ ownerId })
  return result.deletedCount
}
