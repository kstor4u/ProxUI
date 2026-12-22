import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
import { env } from '../../config/env.js'
import { Types } from 'mongoose'
import { HisAgentPreprodAttestation } from '../../models/HisAgentPreprodAttestation.js'
import { HisAdapterTrustKey } from '../../models/HisAdapterTrustKey.js'
import type { SignedAdapterTarget } from '../application-adapter-signatures.js'

export const HIS_AGENT_PREPROD_REQUIRED_CHECKS = [
  'mtls-client-auth', 'uri-san-binding', 'exact-target-binding', 'signed-request-validation',
  'request-expiry', 'request-replay-rejection', 'signed-receipt-validation', 'receipt-expiry',
  'receipt-replay-rejection', 'postcondition-validation', 'persistent-queue-restart',
  'worker-quota-limits', 'audit-log', 'key-rotation', 'revocation-deny-first', 'emergency-stop',
] as const

export class HisAgentPreprodError extends Error {
  constructor(public readonly code: 'invalid' | 'not_found' | 'conflict' | 'blocked', message: string) {
    super(message)
    this.name = 'HisAgentPreprodError'
  }
}

type PreprodCheck = { id: string; status: 'passed' | 'failed'; evidenceDigest: string }

export function createHisAgentPreprodAttestationDigest(input: {
  ownerId: string; instanceId: string; runId: string; target: SignedAdapterTarget
  agentVersion: string; protocolVersion: 1; proxmoxVersion: string
  checks: PreprodCheck[]; keyFingerprint: string; bundleDigest: string; runnerKeyId: string
}) {
  const canonical = {
    ownerId: input.ownerId, instanceId: input.instanceId, runId: input.runId,
    target: { serverId: input.target.serverId, guestType: input.target.guestType, guestId: input.target.guestId, instanceId: input.target.instanceId },
    agentVersion: input.agentVersion, protocolVersion: input.protocolVersion,
    proxmoxVersion: input.proxmoxVersion,
    checks: [...input.checks].map((check) => ({ id: check.id, status: check.status, evidenceDigest: check.evidenceDigest })).sort((a, b) => a.id.localeCompare(b.id)),
    keyFingerprint: input.keyFingerprint, bundleDigest: input.bundleDigest, runnerKeyId: input.runnerKeyId,
  }
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex')
}

function verifyTrustedRunnerSignature(input: {
  runnerKeyId: string; runnerSignature: string; attestationDigest: string
}) {
  const publicKeyPem = env.HIS_PREPROD_RUNNER_TRUST_KEYS_JSON[input.runnerKeyId]
  if (!publicKeyPem) throw new HisAgentPreprodError('blocked', 'The pre-production runner signing key is no longer trusted.')
  try {
    const signature = Buffer.from(input.runnerSignature, 'base64url')
    const publicKey = createPublicKey(publicKeyPem)
    if (signature.length !== 64 || signature.toString('base64url') !== input.runnerSignature
      || publicKey.asymmetricKeyType !== 'ed25519'
      || !verifySignature(null, Buffer.from(input.attestationDigest, 'hex'), publicKey, signature)) {
      throw new Error('Invalid runner signature.')
    }
  } catch {
    throw new HisAgentPreprodError('blocked', 'The signed pre-production evidence is no longer verifiable.')
  }
}

function validateChecks(checks: PreprodCheck[]) {
  if (!Array.isArray(checks) || checks.length !== HIS_AGENT_PREPROD_REQUIRED_CHECKS.length) return false
  const ids = checks.map((check) => check.id)
  return new Set(ids).size === ids.length
    && HIS_AGENT_PREPROD_REQUIRED_CHECKS.every((id) => ids.includes(id))
    && checks.every((check) => ['passed', 'failed'].includes(check.status) && /^[a-f0-9]{64}$/.test(check.evidenceDigest))
}

export async function submitHisAgentPreprodAttestation(input: {
  ownerId: string; actorId: string; instanceId: string; runId: string; target: SignedAdapterTarget
  agentVersion: string; protocolVersion: 1; proxmoxVersion: string
  checks: PreprodCheck[]; keyFingerprint: string; bundleDigest: string; runnerKeyId: string; runnerSignature: string
}) {
  if (![input.ownerId, input.actorId, input.target.serverId].every(Types.ObjectId.isValid)
    || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.instanceId)
    || input.target.instanceId !== input.instanceId
    || !['qemu', 'lxc'].includes(input.target.guestType)
    || !Number.isSafeInteger(input.target.guestId) || input.target.guestId < 100 || input.target.guestId > 999999999
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.runId)
    || !/^[0-9]+\.[0-9]+(?:\.[0-9]+)?$/.test(input.proxmoxVersion)
    || !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(input.agentVersion)
    || input.protocolVersion !== 1
    || !/^[a-f0-9]{64}$/.test(input.keyFingerprint)
    || !/^[a-f0-9]{64}$/.test(input.bundleDigest)
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.runnerKeyId)
    || !/^[A-Za-z0-9_-]{86}$/.test(input.runnerSignature)
    || !validateChecks(input.checks)) {
    throw new HisAgentPreprodError('invalid', 'Disposable pre-production attestation is invalid or incomplete.')
  }
  const digest = createHisAgentPreprodAttestationDigest(input)
  try {
    verifyTrustedRunnerSignature({ runnerKeyId: input.runnerKeyId, runnerSignature: input.runnerSignature, attestationDigest: digest })
  } catch (error) {
    if (error instanceof HisAgentPreprodError) {
      if (error.code === 'blocked') throw new HisAgentPreprodError('not_found', 'Trusted disposable pre-production runner key is not configured.')
      throw error
    }
    throw new HisAgentPreprodError('invalid', 'Disposable pre-production evidence signature is invalid.')
  }
  const pendingKey = await HisAdapterTrustKey.findOne({
    ownerId: input.ownerId, instanceId: input.instanceId, fingerprint: input.keyFingerprint, status: 'pending',
    'target.serverId': input.target.serverId, 'target.guestType': input.target.guestType,
    'target.guestId': input.target.guestId, 'target.instanceId': input.target.instanceId,
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
  }).select('_id').lean()
  if (!pendingKey) throw new HisAgentPreprodError('not_found', 'A pending key with this exact fingerprint and target is required before pre-production submission.')
  const attestationDigest = createHisAgentPreprodAttestationDigest(input)
  try {
    return await HisAgentPreprodAttestation.create({
      ownerId: input.ownerId, instanceId: input.instanceId, runId: input.runId,
      environmentType: 'disposable', target: input.target, agentVersion: input.agentVersion,
      protocolVersion: input.protocolVersion, proxmoxVersion: input.proxmoxVersion,
      checks: input.checks, keyFingerprint: input.keyFingerprint, bundleDigest: input.bundleDigest,
      runnerKeyId: input.runnerKeyId, runnerSignature: input.runnerSignature, attestationDigest, status: 'submitted', submittedBy: input.actorId,
    })
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new HisAgentPreprodError('conflict', 'Pre-production run ID already exists for this adapter.')
    throw error
  }
}

export async function approveHisAgentPreprodAttestation(input: {
  ownerId: string; actorId: string; instanceId: string; runId: string
  attestationDigest: string; confirmation: string; now?: Date
}) {
  const now = input.now ?? new Date()
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.runId)
    || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.instanceId)
    || !/^[a-f0-9]{64}$/.test(input.attestationDigest)
    || input.confirmation !== 'APPROVE ' + input.attestationDigest || !Number.isFinite(now.getTime())) {
    throw new HisAgentPreprodError('invalid', 'Exact pre-production attestation approval confirmation is required.')
  }
  const submitted = await HisAgentPreprodAttestation.findOne({
    ownerId: input.ownerId, instanceId: input.instanceId, runId: input.runId,
    attestationDigest: input.attestationDigest, status: 'submitted',
  }).lean()
  if (!submitted) throw new HisAgentPreprodError('not_found', 'Submitted pre-production attestation not found.')
  const recomputedDigest = createHisAgentPreprodAttestationDigest({
    ownerId: String(submitted.ownerId), instanceId: submitted.instanceId, runId: submitted.runId,
    target: submitted.target as SignedAdapterTarget, agentVersion: submitted.agentVersion,
    protocolVersion: 1, proxmoxVersion: submitted.proxmoxVersion, checks: submitted.checks as PreprodCheck[],
    keyFingerprint: submitted.keyFingerprint, bundleDigest: submitted.bundleDigest, runnerKeyId: submitted.runnerKeyId,
  })
  if (recomputedDigest !== submitted.attestationDigest) throw new HisAgentPreprodError('blocked', 'Stored pre-production evidence digest does not match its immutable fields.')
  verifyTrustedRunnerSignature({ runnerKeyId: submitted.runnerKeyId, runnerSignature: submitted.runnerSignature, attestationDigest: recomputedDigest })
  if (!validateChecks(submitted.checks as PreprodCheck[]) || submitted.checks.some((check: PreprodCheck) => check.status !== 'passed')) {
    throw new HisAgentPreprodError('blocked', 'Every required disposable pre-production check must pass before approval.')
  }
  const approved = await HisAgentPreprodAttestation.findOneAndUpdate({
    ownerId: input.ownerId, instanceId: input.instanceId, runId: input.runId,
    attestationDigest: input.attestationDigest, status: 'submitted',
  }, {
    $set: { status: 'approved', reviewedBy: input.actorId, reviewedAt: now, expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000) },
  }, { new: true, runValidators: true }).select('-ownerId -submittedBy -reviewedBy -revokedBy').lean()
  if (!approved) throw new HisAgentPreprodError('conflict', 'Pre-production attestation changed before approval.')
  return approved
}

export async function rejectHisAgentPreprodAttestation(input: {
  ownerId: string; actorId: string; instanceId: string; runId: string
  attestationDigest: string; confirmation: string; now?: Date
}) {
  const now = input.now ?? new Date()
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.runId)
    || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.instanceId)
    || !/^[a-f0-9]{64}$/.test(input.attestationDigest)
    || input.confirmation !== 'REJECT ' + input.attestationDigest || !Number.isFinite(now.getTime())) {
    throw new HisAgentPreprodError('invalid', 'Exact pre-production attestation rejection confirmation is required.')
  }
  const rejected = await HisAgentPreprodAttestation.findOneAndUpdate({
    ownerId: input.ownerId, instanceId: input.instanceId, runId: input.runId,
    attestationDigest: input.attestationDigest, status: 'submitted',
  }, {
    $set: { status: 'rejected', reviewedBy: input.actorId, reviewedAt: now },
  }, { new: true, runValidators: true }).select('-ownerId -submittedBy -reviewedBy -revokedBy').lean()
  if (!rejected) throw new HisAgentPreprodError('conflict', 'Submitted pre-production attestation is missing or changed.')
  return rejected
}

export async function revokeHisAgentPreprodAttestation(input: {
  ownerId: string; actorId: string; instanceId: string; runId: string
  attestationDigest: string; confirmation: string; now?: Date
}) {
  const now = input.now ?? new Date()
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.runId)
    || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.instanceId)
    || !/^[a-f0-9]{64}$/.test(input.attestationDigest)
    || input.confirmation !== 'REVOKE ' + input.attestationDigest || !Number.isFinite(now.getTime())) {
    throw new HisAgentPreprodError('invalid', 'Exact pre-production attestation revocation confirmation is required.')
  }
  const revoked = await HisAgentPreprodAttestation.findOneAndUpdate({
    ownerId: input.ownerId, instanceId: input.instanceId, runId: input.runId,
    attestationDigest: input.attestationDigest, status: 'approved',
  }, {
    $set: { status: 'revoked', revokedBy: input.actorId, revokedAt: now },
  }, { new: true, runValidators: true }).select('-ownerId -submittedBy -reviewedBy -revokedBy').lean()
  if (!revoked) throw new HisAgentPreprodError('conflict', 'Approved pre-production attestation is missing or changed.')
  // Revoke keys immediately; trust lookup also requires a currently approved attestation.
  await HisAdapterTrustKey.updateMany({
    ownerId: input.ownerId, instanceId: input.instanceId, status: { $in: ['pending', 'active'] },
  }, { $set: { status: 'revoked', revokedBy: input.actorId, revokedAt: now } }, { runValidators: true })
  return revoked
}

export async function assertHisAgentPreprodGate(input: {
  ownerId: string; instanceId: string; target: SignedAdapterTarget; keyFingerprint: string; now?: Date
}) {
  const now = input.now ?? new Date()
  if (!Types.ObjectId.isValid(input.ownerId) || !Types.ObjectId.isValid(input.target.serverId)
    || input.target.instanceId !== input.instanceId || !['qemu', 'lxc'].includes(input.target.guestType)
    || !Number.isSafeInteger(input.target.guestId) || input.target.guestId < 100 || input.target.guestId > 999999999
    || !/^[a-f0-9]{64}$/.test(input.keyFingerprint)
    || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.instanceId) || !Number.isFinite(now.getTime())) {
    throw new HisAgentPreprodError('invalid', 'Invalid pre-production gate target.')
  }
  const attestation = await HisAgentPreprodAttestation.findOne({
    ownerId: input.ownerId, instanceId: input.instanceId,
    'target.serverId': input.target.serverId, 'target.guestType': input.target.guestType,
    'target.guestId': input.target.guestId, 'target.instanceId': input.target.instanceId,
    keyFingerprint: input.keyFingerprint, status: 'approved', expiresAt: { $gt: now },
  }).select('_id attestationDigest expiresAt ownerId instanceId runId target agentVersion protocolVersion proxmoxVersion checks keyFingerprint bundleDigest runnerKeyId runnerSignature').lean()
  if (!attestation) throw new HisAgentPreprodError('blocked', 'An approved, unexpired disposable pre-production attestation is required for this exact adapter target.')
  const recomputedDigest = createHisAgentPreprodAttestationDigest({
    ownerId: String(attestation.ownerId), instanceId: attestation.instanceId, runId: attestation.runId,
    target: attestation.target as SignedAdapterTarget, agentVersion: attestation.agentVersion,
    protocolVersion: 1, proxmoxVersion: attestation.proxmoxVersion, checks: attestation.checks as PreprodCheck[],
    keyFingerprint: attestation.keyFingerprint, bundleDigest: attestation.bundleDigest, runnerKeyId: attestation.runnerKeyId,
  })
  if (recomputedDigest !== attestation.attestationDigest) throw new HisAgentPreprodError('blocked', 'Stored pre-production evidence digest does not match its immutable fields.')
  verifyTrustedRunnerSignature({ runnerKeyId: attestation.runnerKeyId, runnerSignature: attestation.runnerSignature, attestationDigest: recomputedDigest })
  return attestation
}

export async function listHisAgentPreprodAttestations(ownerId: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new HisAgentPreprodError('invalid', 'Invalid pre-production attestation owner.')
  return HisAgentPreprodAttestation.find({ ownerId })
    .select('-ownerId -submittedBy -reviewedBy -revokedBy')
    .sort({ createdAt: -1 }).limit(100).lean()
}
