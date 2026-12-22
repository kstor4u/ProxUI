import { assertHisAgentPreprodGate } from './preprod-attestations.js'
import { createHash, createPublicKey, type KeyLike } from 'node:crypto'
import { Types } from 'mongoose'
import { HisAdapterTrustKey } from '../../models/HisAdapterTrustKey.js'
import { verifyAndConsumeAdapterPlanRequest, verifyAndPersistAdapterReceipt } from './adapter-replay-store.js'
import type { SignedAdapterTarget } from '../application-adapter-signatures.js'

export class HisAdapterTrustKeyError extends Error {
  constructor(public readonly code: 'invalid' | 'not_found' | 'conflict' | 'revoked', message: string) {
    super(message)
    this.name = 'HisAdapterTrustKeyError'
  }
}

export function parseHisAdapterEd25519PublicKey(pem: string) {
  if (typeof pem !== 'string' || pem.length < 80 || pem.length > 4096) {
    throw new HisAdapterTrustKeyError('invalid', 'Ed25519 public key PEM is invalid.')
  }
  try {
    const key = createPublicKey(pem)
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Unsupported key type')
    const der = key.export({ type: 'spki', format: 'der' })
    return {
      key,
      fingerprint: createHash('sha256').update(der).digest('hex'),
    }
  } catch {
    throw new HisAdapterTrustKeyError('invalid', 'Only a valid Ed25519 public key is accepted.')
  }
}

function validTarget(target: SignedAdapterTarget) {
  return Types.ObjectId.isValid(target.serverId)
    && /^[A-Za-z0-9._:-]{1,128}$/.test(target.instanceId)
    && Number.isSafeInteger(target.guestId) && target.guestId >= 100 && target.guestId <= 999999999
}

export async function registerHisAdapterTrustKey(input: {
  ownerId: string
  actorId: string
  keyId: string
  target: SignedAdapterTarget
  publicKeyPem: string
  expiresAt?: Date
}) {
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)
    || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(input.keyId)
    || !validTarget(input.target)
    || input.expiresAt !== undefined && (!Number.isFinite(input.expiresAt.getTime()) || input.expiresAt.getTime() <= Date.now())) {
    throw new HisAdapterTrustKeyError('invalid', 'Invalid adapter trust key metadata.')
  }
  const parsed = parseHisAdapterEd25519PublicKey(input.publicKeyPem)
  try {
    return await HisAdapterTrustKey.create({
      ownerId: input.ownerId,
      keyId: input.keyId,
      instanceId: input.target.instanceId,
      target: input.target,
      publicKeyPem: input.publicKeyPem,
      fingerprint: parsed.fingerprint,
      status: 'pending',
      createdBy: input.actorId,
      expiresAt: input.expiresAt ?? null,
    })
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new HisAdapterTrustKeyError('conflict', 'Adapter key ID already exists for this owner.')
    throw error
  }
}

export async function listHisAdapterTrustKeys(ownerId: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new HisAdapterTrustKeyError('invalid', 'Invalid adapter trust key owner.')
  return HisAdapterTrustKey.find({ ownerId }).select('-ownerId -createdBy -approvedBy -revokedBy -publicKeyPem').sort({ createdAt: -1 }).lean()
}

export async function activateHisAdapterTrustKey(input: {
  ownerId: string
  actorId: string
  keyId: string
  expectedFingerprint: string
  confirmation: string
  now?: Date
}) {
  const now = input.now ?? new Date()
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)
    || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(input.keyId)
    || !/^[a-f0-9]{64}$/.test(input.expectedFingerprint)
    || input.confirmation !== 'ACTIVATE ' + input.expectedFingerprint
    || !Number.isFinite(now.getTime())) {
    throw new HisAdapterTrustKeyError('invalid', 'Invalid adapter key activation confirmation.')
  }
  const pending = await HisAdapterTrustKey.findOne({
    ownerId: input.ownerId, keyId: input.keyId, fingerprint: input.expectedFingerprint, status: 'pending',
    $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
  }).select('instanceId target').lean()
  if (!pending) throw new HisAdapterTrustKeyError('conflict', 'Pending adapter key was not found.')
  await assertHisAgentPreprodGate({ ownerId: input.ownerId, instanceId: pending.instanceId, target: pending.target, keyFingerprint: input.expectedFingerprint, now })
  let key: Awaited<ReturnType<typeof HisAdapterTrustKey.findOneAndUpdate>>
  try {
    key = await HisAdapterTrustKey.findOneAndUpdate({
    ownerId: input.ownerId, keyId: input.keyId, fingerprint: input.expectedFingerprint,
    status: 'pending', $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
  }, {
    $set: { status: 'active', approvedBy: input.actorId, approvedAt: now },
  }, { new: true, runValidators: true }).select('-ownerId -createdBy -approvedBy -revokedBy -publicKeyPem').lean()
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new HisAdapterTrustKeyError('conflict', 'Another active key is already registered for this adapter instance.')
    throw error
  }
  if (!key) throw new HisAdapterTrustKeyError('conflict', 'Pending adapter key changed, expired or is already active/revoked.')
  return key
}

export async function revokeHisAdapterTrustKey(input: {
  ownerId: string
  actorId: string
  keyId: string
  expectedFingerprint: string
  confirmation: string
  now?: Date
}) {
  const now = input.now ?? new Date()
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)
    || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(input.keyId)
    || !/^[a-f0-9]{64}$/.test(input.expectedFingerprint)
    || input.confirmation !== 'REVOKE ' + input.expectedFingerprint
    || !Number.isFinite(now.getTime())) {
    throw new HisAdapterTrustKeyError('invalid', 'Invalid adapter key revocation confirmation.')
  }
  const key = await HisAdapterTrustKey.findOneAndUpdate({
    ownerId: input.ownerId, keyId: input.keyId, fingerprint: input.expectedFingerprint,
    status: { $in: ['pending', 'active'] },
  }, {
    $set: { status: 'revoked', revokedBy: input.actorId, revokedAt: now },
  }, { new: true, runValidators: true }).select('-ownerId -createdBy -approvedBy -revokedBy -publicKeyPem').lean()
  if (!key) throw new HisAdapterTrustKeyError('conflict', 'Adapter key is already revoked or its fingerprint changed.')
  return key
}

/** Resolve trust from MongoDB on every call; no in-process key cache can outlive revocation. */
export async function getActiveHisAdapterPublicKey(input: {
  ownerId: string
  keyId: string
  instanceId: string
  target: SignedAdapterTarget
  now?: Date
}): Promise<KeyLike> {
  const now = input.now ?? new Date()
  if (!Types.ObjectId.isValid(input.ownerId) || !validTarget(input.target)
    || input.target.instanceId !== input.instanceId || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(input.keyId)) {
    throw new HisAdapterTrustKeyError('invalid', 'Invalid adapter trust lookup.')
  }
  const record = await HisAdapterTrustKey.findOne({
    ownerId: input.ownerId, keyId: input.keyId, instanceId: input.instanceId,
    target: input.target, status: 'active',
    $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
  }).select('+publicKeyPem').lean()
  if (!record) throw new HisAdapterTrustKeyError('revoked', 'No active, unexpired key is trusted for this exact adapter target.')
  await assertHisAgentPreprodGate({ ownerId: input.ownerId, instanceId: input.instanceId, target: input.target, keyFingerprint: record.fingerprint, now })
  return parseHisAdapterEd25519PublicKey(record.publicKeyPem).key
}

export async function verifyAndConsumeTrustedAdapterPlanRequest(input: {
  ownerId: string; keyId: string; instanceId: string; target: SignedAdapterTarget; envelope: unknown;
  adapterId: string; adapterVersion: string; now?: Date
}) {
  const publicKey = await getActiveHisAdapterPublicKey(input)
  return verifyAndConsumeAdapterPlanRequest({
    ownerId: input.ownerId, envelope: input.envelope, publicKey, expectedTarget: input.target,
    expectedAdapterId: input.adapterId, expectedAdapterVersion: input.adapterVersion, now: input.now,
  })
}

export async function verifyAndPersistTrustedAdapterReceipt(input: {
  ownerId: string; keyId: string; instanceId: string; target: SignedAdapterTarget
  receipt: unknown; expectedRequestId: string; expectedNonce: string; expectedPlanDigest: string;
  adapterId: string; adapterVersion: string; now?: Date
}) {
  const publicKey = await getActiveHisAdapterPublicKey(input)
  return verifyAndPersistAdapterReceipt({
    ownerId: input.ownerId, receipt: input.receipt, publicKey, expectedTarget: input.target,
    expectedRequestId: input.expectedRequestId, expectedNonce: input.expectedNonce,
    expectedPlanDigest: input.expectedPlanDigest, expectedAdapterId: input.adapterId,
    expectedAdapterVersion: input.adapterVersion, now: input.now,
  })
}

/** Emergency stop: atomically revoke every pending or active key for one adapter instance. */
export async function emergencyRevokeHisAdapterInstance(input: {
  ownerId: string
  actorId: string
  instanceId: string
  confirmation: string
  now?: Date
}) {
  const now = input.now ?? new Date()
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)
    || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.instanceId)
    || input.confirmation !== 'STOP ' + input.instanceId
    || !Number.isFinite(now.getTime())) {
    throw new HisAdapterTrustKeyError('invalid', 'Invalid adapter emergency-stop confirmation.')
  }
  const result = await HisAdapterTrustKey.updateMany({
    ownerId: input.ownerId, instanceId: input.instanceId, status: { $in: ['pending', 'active'] },
  }, {
    $set: { status: 'revoked', revokedBy: input.actorId, revokedAt: now },
  }, { runValidators: true })
  return { instanceId: input.instanceId, revokedCount: result.modifiedCount, stoppedAt: now }
}
