import { createHash, sign as cryptoSign, verify as cryptoVerify, type KeyLike } from 'node:crypto'
import { z } from 'zod'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const MAX_ADAPTER_ENVELOPE_BYTES = 16 * 1024
const adapterIdentitySchema = z.object({
  adapterId: z.string().min(1).max(96).regex(/^[a-z0-9][a-z0-9.-]{0,95}$/),
  adapterVersion: z.string().max(128).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/),
}).strict()

const targetSchema = z.object({
  serverId: z.string().min(1).max(128),
  guestType: z.enum(['qemu', 'lxc']),
  guestId: z.number().int().min(100).max(999999999),
  instanceId: z.string().min(1).max(128),
}).strict()

const signedPlanBodySchema = z.object({
  protocolVersion: z.literal(2),
  kind: z.literal('plan-request'),
  requestId: z.string().uuid(),
  nonce: z.string().regex(/^[a-f0-9]{64}$/),
  issuedAt: z.string().datetime({ offset: true }),
  expiresAt: z.string().datetime({ offset: true }),
  ...adapterIdentitySchema.shape,
  target: targetSchema,
  planDigest: digest,
}).strict()

const signedReceiptBodySchema = z.object({
  protocolVersion: z.literal(2),
  kind: z.literal('plan-receipt'),
  receiptId: z.string().uuid(),
  requestId: z.string().uuid(),
  nonce: z.string().regex(/^[a-f0-9]{64}$/),
  observedAt: z.string().datetime({ offset: true }),
  ...adapterIdentitySchema.shape,
  target: targetSchema,
  planDigest: digest,
  effectState: z.enum(['not_started', 'verified_complete', 'ambiguous']),
  postconditions: z.array(z.object({
    id: z.string().min(1).max(96).regex(/^[a-z0-9][a-z0-9.-]*$/),
    status: z.enum(['passed', 'failed', 'unknown']),
    evidenceDigest: digest.optional(),
  }).strict()).max(32),
}).strict().superRefine((receipt, ctx) => {
  const ids = receipt.postconditions.map((condition) => condition.id)
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: 'custom', path: ['postconditions'], message: 'Receipt postcondition IDs must be unique.' })
  }
  if (receipt.effectState === 'verified_complete'
    && (receipt.postconditions.length === 0 || receipt.postconditions.some((condition) => condition.status !== 'passed'))) {
    ctx.addIssue({ code: 'custom', path: ['postconditions'], message: 'Verified-complete receipts require at least one passing postcondition and no failed or unknown checks.' })
  }
})

const signatureSchema = z.string().regex(/^[A-Za-z0-9_-]{80,100}$/)

export const signedAdapterPlanRequestSchema = signedPlanBodySchema.extend({ signature: signatureSchema }).strict()
export const signedAdapterReceiptSchema = signedReceiptBodySchema.extend({ signature: signatureSchema }).strict()

export type SignedAdapterTarget = z.infer<typeof targetSchema>
export type SignedAdapterReceipt = z.infer<typeof signedAdapterReceiptSchema>

function canonical(value: unknown): string {
  return JSON.stringify(value)
}

function assertEnvelopeSize(value: unknown) {
  if (Buffer.byteLength(canonical(value), 'utf8') > MAX_ADAPTER_ENVELOPE_BYTES) {
    throw new Error('Signed adapter envelope exceeds the maximum payload size.')
  }
}

function signatureFor(value: unknown, privateKey: KeyLike): string {
  return cryptoSign(null, Buffer.from(canonical(value)), privateKey).toString('base64url')
}

function validSignature(value: unknown, signature: string, publicKey: KeyLike): boolean {
  try {
    return cryptoVerify(null, Buffer.from(canonical(value)), publicKey, Buffer.from(signature, 'base64url'))
  } catch {
    return false
  }
}

function sameTarget(left: SignedAdapterTarget, right: SignedAdapterTarget): boolean {
  return left.serverId === right.serverId && left.guestType === right.guestType
    && left.guestId === right.guestId && left.instanceId === right.instanceId
}

export function signAdapterPlanRequest(input: unknown, privateKey: KeyLike) {
  const body = signedPlanBodySchema.parse(input)
  assertEnvelopeSize(body)
  if (Date.parse(body.expiresAt) <= Date.parse(body.issuedAt)) throw new Error('Plan request expiry must follow its issue time.')
  return signedAdapterPlanRequestSchema.parse({ ...body, signature: signatureFor(body, privateKey) })
}

/** Verify an immutable, target-bound plan request. This function never dispatches work. */
export function verifyAdapterPlanRequest(input: unknown, options: {
  publicKey: KeyLike
  expectedTarget: SignedAdapterTarget
  expectedAdapterId: string
  expectedAdapterVersion: string
  now?: Date
  maxLifetimeMs?: number
}) {
  const envelope = signedAdapterPlanRequestSchema.parse(input)
  const { signature, ...body } = envelope
  assertEnvelopeSize(body)
  const now = options.now ?? new Date()
  const issuedAt = Date.parse(body.issuedAt)
  const expiresAt = Date.parse(body.expiresAt)
  const maxLifetimeMs = options.maxLifetimeMs ?? 300000
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(maxLifetimeMs) || maxLifetimeMs < 1000 || maxLifetimeMs > 300000
    || issuedAt > now.getTime() + 30000 || expiresAt <= now.getTime() || expiresAt - issuedAt > maxLifetimeMs
    || body.adapterId !== options.expectedAdapterId || body.adapterVersion !== options.expectedAdapterVersion
    || !sameTarget(body.target, options.expectedTarget) || !validSignature(body, signature, options.publicKey)) {
    throw new Error('Signed plan request is invalid, expired, or bound to another target.')
  }
  return { ...body, requestDigest: createHash('sha256').update(canonical(body)).digest('hex') }
}

export function signAdapterReceipt(input: unknown, privateKey: KeyLike): SignedAdapterReceipt {
  const body = signedReceiptBodySchema.parse(input)
  assertEnvelopeSize(body)
  return signedAdapterReceiptSchema.parse({ ...body, signature: signatureFor(body, privateKey) })
}

/** Verify a signed receipt and consume its ID atomically in the caller's persistent replay store. */
export async function verifyAdapterReceipt(input: unknown, options: {
  publicKey: KeyLike
  expectedTarget: SignedAdapterTarget
  expectedRequestId: string
  expectedNonce: string
  expectedPlanDigest: string
  expectedAdapterId: string
  expectedAdapterVersion: string
  now?: Date
  maxAgeMs?: number
  consumeReceiptId: (receiptId: string) => Promise<boolean>
}) {
  const receipt = signedAdapterReceiptSchema.parse(input)
  const { signature, ...body } = receipt
  assertEnvelopeSize(body)
  const now = options.now ?? new Date()
  const observedAt = Date.parse(body.observedAt)
  const maxAgeMs = options.maxAgeMs ?? 300000
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(maxAgeMs) || maxAgeMs < 1000 || maxAgeMs > 86400000
    || observedAt > now.getTime() + 30000 || now.getTime() - observedAt > maxAgeMs
    || body.requestId !== options.expectedRequestId || body.nonce !== options.expectedNonce || body.planDigest !== options.expectedPlanDigest
    || body.adapterId !== options.expectedAdapterId || body.adapterVersion !== options.expectedAdapterVersion
    || !sameTarget(body.target, options.expectedTarget) || !validSignature(body, signature, options.publicKey)) {
    throw new Error('Signed adapter receipt is invalid, stale, or bound to another request or target.')
  }
  if (!await options.consumeReceiptId(body.receiptId)) throw new Error('Signed adapter receipt has already been consumed.')
  return body
}

export function digestAdapterEvidence(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex')
}
