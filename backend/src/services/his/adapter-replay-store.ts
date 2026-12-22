import { createHash, type KeyLike } from 'node:crypto'
import { Types } from 'mongoose'
import { HisAdapterRequestNonce } from '../../models/HisAdapterRequestNonce.js'
import { HisAdapterReceipt } from '../../models/HisAdapterReceipt.js'
import {
  verifyAdapterPlanRequest, verifyAdapterReceipt,
  type SignedAdapterTarget, type SignedAdapterReceipt,
} from '../application-adapter-signatures.js'

export class HisAdapterReplayError extends Error {
  constructor(public readonly code: 'invalid' | 'replay', message: string) {
    super(message)
    this.name = 'HisAdapterReplayError'
  }
}

function sameTarget(left: SignedAdapterTarget, right: SignedAdapterTarget): boolean {
  return left.serverId === right.serverId && left.guestType === right.guestType
    && left.guestId === right.guestId && left.instanceId === right.instanceId
}

function duplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
}

/** Verify and atomically consume a signed request ID and nonce in MongoDB before any future dispatch. */
export async function verifyAndConsumeAdapterPlanRequest(input: {
  ownerId: string
  envelope: unknown
  publicKey: KeyLike
  expectedTarget: SignedAdapterTarget
  expectedAdapterId: string
  expectedAdapterVersion: string
  now?: Date
}) {
  if (!Types.ObjectId.isValid(input.ownerId)) throw new HisAdapterReplayError('invalid', 'Invalid adapter request owner.')
  let verified: ReturnType<typeof verifyAdapterPlanRequest>
  try {
    verified = verifyAdapterPlanRequest(input.envelope, {
      publicKey: input.publicKey, expectedTarget: input.expectedTarget,
      expectedAdapterId: input.expectedAdapterId, expectedAdapterVersion: input.expectedAdapterVersion, now: input.now,
    })
  } catch {
    throw new HisAdapterReplayError('invalid', 'Signed adapter request verification failed.')
  }
  try {
    await HisAdapterRequestNonce.create({
      ownerId: input.ownerId,
      protocolVersion: verified.protocolVersion,
      requestId: verified.requestId,
      adapterId: verified.adapterId,
      adapterVersion: verified.adapterVersion,
      nonce: verified.nonce,
      planDigest: verified.planDigest,
      target: verified.target,
      issuedAt: new Date(verified.issuedAt),
      expiresAt: new Date(verified.expiresAt),
    })
  } catch (error) {
    if (duplicateKey(error)) throw new HisAdapterReplayError('replay', 'Signed adapter request ID or nonce has already been consumed.')
    throw error
  }
  return verified
}

/** Verify a signed receipt and persist its ID atomically; duplicate receipt IDs are rejected as replay. */
export async function verifyAndPersistAdapterReceipt(input: {
  ownerId: string
  receipt: unknown
  publicKey: KeyLike
  expectedTarget: SignedAdapterTarget
  expectedRequestId: string
  expectedNonce: string
  expectedPlanDigest: string
  expectedAdapterId: string
  expectedAdapterVersion: string
  now?: Date
}) {
  if (!Types.ObjectId.isValid(input.ownerId)) throw new HisAdapterReplayError('invalid', 'Invalid adapter receipt owner.')
  const request = await HisAdapterRequestNonce.findOne({
    ownerId: input.ownerId, requestId: input.expectedRequestId,
  }).lean()
  if (!request || request.protocolVersion !== 2 || request.nonce !== input.expectedNonce
    || request.planDigest !== input.expectedPlanDigest
    || request.adapterId !== input.expectedAdapterId
    || request.adapterVersion !== input.expectedAdapterVersion
    || !sameTarget(request.target, input.expectedTarget)) {
    throw new HisAdapterReplayError('invalid', 'Signed adapter receipt has no matching consumed request.')
  }
  const receiptObservedAt = Date.parse(verifiedObservedAt(input.receipt))
  if (!Number.isFinite(receiptObservedAt) || receiptObservedAt < request.issuedAt.getTime() || receiptObservedAt > request.expiresAt.getTime()) {
    throw new HisAdapterReplayError('invalid', 'Signed adapter receipt observation is outside the originating request lifetime.')
  }
  let inserted: unknown = null
  let persistenceError: unknown = null
  let signatureDigest = ''
  const raw = input.receipt as Partial<SignedAdapterReceipt>
  if (typeof raw?.signature === 'string') {
    signatureDigest = createHash('sha256').update(raw.signature, 'utf8').digest('hex')
  }
  let verified: Awaited<ReturnType<typeof verifyAdapterReceipt>>
  try {
    verified = await verifyAdapterReceipt(input.receipt, {
      publicKey: input.publicKey,
      expectedTarget: input.expectedTarget,
      expectedRequestId: input.expectedRequestId,
      expectedNonce: input.expectedNonce,
      expectedPlanDigest: input.expectedPlanDigest,
      expectedAdapterId: input.expectedAdapterId,
      expectedAdapterVersion: input.expectedAdapterVersion,
      now: input.now,
      consumeReceiptId: async (receiptId: string) => {
        try {
          const observedAt = new Date(verifiedObservedAt(input.receipt))
          inserted = await HisAdapterReceipt.create({
            ownerId: input.ownerId,
            protocolVersion: 2,
            receiptId,
            requestId: input.expectedRequestId,
            nonce: input.expectedNonce,
            adapterId: input.expectedAdapterId,
            adapterVersion: input.expectedAdapterVersion,
            planDigest: input.expectedPlanDigest,
            target: input.expectedTarget,
            effectState: raw.effectState,
            postconditions: raw.postconditions,
            observedAt,
            signatureDigest,
            expiresAt: new Date(observedAt.getTime() + 180 * 24 * 60 * 60 * 1000),
          })
          return true
        } catch (error) {
          if (duplicateKey(error)) return false
          persistenceError = error
          return false
        }
      },
    })
  } catch (error) {
    if (persistenceError) throw persistenceError
    if (error instanceof Error && error.message.includes('already been consumed')) {
      throw new HisAdapterReplayError('replay', 'Signed adapter receipt has already been consumed.')
    }
    throw new HisAdapterReplayError('invalid', 'Signed adapter receipt verification failed.')
  }
  return { receipt: verified, stored: inserted }
}

function verifiedObservedAt(receipt: unknown): string {
  if (!receipt || typeof receipt !== 'object' || !('observedAt' in receipt) || typeof receipt.observedAt !== 'string') {
    throw new Error('Missing receipt observation timestamp')
  }
  return receipt.observedAt
}
