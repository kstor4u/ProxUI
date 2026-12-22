import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, sign } from 'node:crypto'

const mocks = vi.hoisted(() => ({ runnerKeys: {} as Record<string, string>, create: vi.fn(), findOne: vi.fn(), findOneAndUpdate: vi.fn(), keyFindOne: vi.fn(), keyUpdateMany: vi.fn() }))
vi.mock('../../config/env.js', () => ({ env: { HIS_PREPROD_RUNNER_TRUST_KEYS_JSON: mocks.runnerKeys } }))
vi.mock('../../models/HisAgentPreprodAttestation.js', () => ({
  HisAgentPreprodAttestation: { create: mocks.create, findOne: mocks.findOne, findOneAndUpdate: mocks.findOneAndUpdate },
}))
vi.mock('../../models/HisAdapterTrustKey.js', () => ({ HisAdapterTrustKey: { findOne: mocks.keyFindOne, updateMany: mocks.keyUpdateMany } }))

import {
  HIS_AGENT_PREPROD_REQUIRED_CHECKS, approveHisAgentPreprodAttestation,
  assertHisAgentPreprodGate, rejectHisAgentPreprodAttestation, revokeHisAgentPreprodAttestation,
  submitHisAgentPreprodAttestation, createHisAgentPreprodAttestationDigest,
} from './preprod-attestations.js'

const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const target = { serverId: '507f1f77bcf86cd799439013', guestType: 'lxc' as const, guestId: 114, instanceId: 'proxui-1' }
const runId = 'f7e6a10a-4f4e-4d7b-ae19-3b7c8fdb8a2c'
const now = new Date('2026-12-22T12:00:00.000Z')
const runnerPair = generateKeyPairSync('ed25519')
const runnerPublicKeyPem = runnerPair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const checks = HIS_AGENT_PREPROD_REQUIRED_CHECKS.map((id) => ({ id, status: 'passed' as const, evidenceDigest: 'b'.repeat(64) }))
const validInput = () => {
  const input = {
    ownerId, actorId, instanceId: target.instanceId, runId, target,
    agentVersion: '2.66.0', protocolVersion: 1 as const, proxmoxVersion: '8.3.2',
    checks, keyFingerprint: 'd'.repeat(64), bundleDigest: 'c'.repeat(64), runnerKeyId: 'ci-runner-1',
  }
  const digest = createHisAgentPreprodAttestationDigest(input)
  return { ...input, runnerSignature: sign(null, Buffer.from(digest, 'hex'), runnerPair.privateKey).toString('base64url') }
}

describe('HIS disposable pre-production attestation gate', () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.runnerKeys['ci-runner-1'] = runnerPublicKeyPem; mocks.keyFindOne.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ _id: 'pending-key' }) }) })

  it('requires every fixed check exactly once and persists an owner/target-bound digest', async () => {
    mocks.create.mockResolvedValue({ status: 'submitted' })
    const result = await submitHisAgentPreprodAttestation(validInput())
    expect(result.status).toBe('submitted')
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, submittedBy: actorId, instanceId: target.instanceId, target,
      environmentType: 'disposable', status: 'submitted',
      attestationDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    }))
    expect(mocks.create.mock.calls[0]?.[0]).not.toHaveProperty('actorId')
    mocks.keyFindOne.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(null) })
    await expect(submitHisAgentPreprodAttestation(validInput())).rejects.toMatchObject({ code: 'not_found' })
    await expect(submitHisAgentPreprodAttestation({ ...validInput(), checks: checks.slice(1) }))
      .rejects.toMatchObject({ code: 'invalid' })
    await expect(submitHisAgentPreprodAttestation({
      ...validInput(), checks: checks.map((check, index) => index === 0 ? { ...check, status: 'passed' as const } : check).concat(checks[0]!),
    })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('rejects unsigned, tampered and untrusted runner evidence before looking up the adapter key', async () => {
    const input = validInput()
    await expect(submitHisAgentPreprodAttestation({ ...input, runnerSignature: 'A'.repeat(86) }))
      .rejects.toMatchObject({ code: 'invalid' })
    await expect(submitHisAgentPreprodAttestation({ ...input, checks: input.checks.map((check, index) => index === 0 ? { ...check, evidenceDigest: 'e'.repeat(64) } : check) }))
      .rejects.toMatchObject({ code: 'invalid' })
    await expect(submitHisAgentPreprodAttestation({ ...input, runnerKeyId: 'unknown-runner' }))
      .rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.keyFindOne).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('approves only a fully passing attestation with exact digest confirmation', async () => {
    const input = validInput()
    const attestationDigest = createHisAgentPreprodAttestationDigest(input)
    mocks.findOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({
      ...input, ownerId, attestationDigest, status: 'submitted',
    }) })
    mocks.findOneAndUpdate.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ status: 'approved', attestationDigest }) })
    await expect(approveHisAgentPreprodAttestation({
      ownerId, actorId, instanceId: target.instanceId, runId, attestationDigest,
      confirmation: 'APPROVE wrong', now,
    })).rejects.toMatchObject({ code: 'invalid' })
    await expect(approveHisAgentPreprodAttestation({
      ownerId, actorId, instanceId: target.instanceId, runId, attestationDigest,
      confirmation: 'APPROVE ' + attestationDigest, now,
    })).resolves.toMatchObject({ status: 'approved' })
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId, instanceId: target.instanceId, runId, attestationDigest, status: 'submitted' }),
      { $set: { status: 'approved', reviewedBy: actorId, reviewedAt: now, expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000) } },
      { new: true, runValidators: true },
    )
  })

  it('refuses approval if one required check failed', async () => {
    const input = validInput()
    const failedChecks = checks.map((check, index) => index === 0 ? { ...check, status: 'failed' as const } : check)
    const failedInput = { ...input, checks: failedChecks }
    const attestationDigest = createHisAgentPreprodAttestationDigest(failedInput)
    const failedSignature = sign(null, Buffer.from(attestationDigest, 'hex'), runnerPair.privateKey).toString('base64url')
    mocks.findOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({
      ...failedInput, runnerSignature: failedSignature, ownerId, attestationDigest, status: 'submitted',
    }) })
    await expect(approveHisAgentPreprodAttestation({
      ownerId, actorId, instanceId: target.instanceId, runId, attestationDigest,
      confirmation: 'APPROVE ' + attestationDigest, now,
    })).rejects.toMatchObject({ code: 'blocked' })
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('records an explicit digest-confirmed rejection for failed submitted evidence', async () => {
    const attestationDigest = 'a'.repeat(64)
    mocks.findOneAndUpdate.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ status: 'rejected' }) })
    await expect(rejectHisAgentPreprodAttestation({
      ownerId, actorId, instanceId: target.instanceId, runId, attestationDigest,
      confirmation: 'REJECT ' + attestationDigest, now,
    })).resolves.toMatchObject({ status: 'rejected' })
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId, instanceId: target.instanceId, runId, attestationDigest, status: 'submitted' }),
      { $set: { status: 'rejected', reviewedBy: actorId, reviewedAt: now } },
      { new: true, runValidators: true },
    )
  })

  it('revokes trust keys when an approved attestation is revoked', async () => {
    const attestationDigest = 'a'.repeat(64)
    mocks.findOneAndUpdate.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ status: 'revoked' }) })
    mocks.keyUpdateMany.mockResolvedValue({ modifiedCount: 1 })
    await expect(revokeHisAgentPreprodAttestation({
      ownerId, actorId, instanceId: target.instanceId, runId, attestationDigest,
      confirmation: 'REVOKE ' + attestationDigest, now,
    })).resolves.toMatchObject({ status: 'revoked' })
    expect(mocks.keyUpdateMany).toHaveBeenCalledWith(
      { ownerId, instanceId: target.instanceId, status: { $in: ['pending', 'active'] } },
      { $set: { status: 'revoked', revokedBy: actorId, revokedAt: now } },
      { runValidators: true },
    )
  })

  it('blocks key trust when no approved, unexpired attestation exists for the exact target', async () => {
    mocks.findOne.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(null) })
    await expect(assertHisAgentPreprodGate({ ownerId, instanceId: target.instanceId, target, keyFingerprint: 'd'.repeat(64), now }))
      .rejects.toMatchObject({ code: 'blocked' })
    expect(mocks.findOne).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, instanceId: target.instanceId, 'target.serverId': target.serverId, 'target.guestType': target.guestType,
      'target.guestId': target.guestId, 'target.instanceId': target.instanceId, keyFingerprint: 'd'.repeat(64), status: 'approved', expiresAt: { $gt: now },
    }))
  })
})
