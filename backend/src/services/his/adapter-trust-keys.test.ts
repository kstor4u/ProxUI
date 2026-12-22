import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'

const mocks = vi.hoisted(() => ({ create: vi.fn(), find: vi.fn(), findOne: vi.fn(), findOneAndUpdate: vi.fn(), updateMany: vi.fn() }))
vi.mock('./preprod-attestations.js', () => ({ assertHisAgentPreprodGate: vi.fn().mockResolvedValue({ attestationDigest: 'a'.repeat(64) }) }))
vi.mock('../../models/HisAdapterTrustKey.js', () => ({
  HisAdapterTrustKey: { create: mocks.create, find: mocks.find, findOne: mocks.findOne, findOneAndUpdate: mocks.findOneAndUpdate, updateMany: mocks.updateMany },
}))

import {
  activateHisAdapterTrustKey, emergencyRevokeHisAdapterInstance, getActiveHisAdapterPublicKey, listHisAdapterTrustKeys,
  parseHisAdapterEd25519PublicKey, registerHisAdapterTrustKey, revokeHisAdapterTrustKey,
} from './adapter-trust-keys.js'

const { publicKey } = generateKeyPairSync('ed25519')
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const target = { serverId: '507f1f77bcf86cd799439013', guestType: 'lxc' as const, guestId: 114, instanceId: 'proxui-1' }
const fingerprint = parseHisAdapterEd25519PublicKey(publicKeyPem).fingerprint
const now = new Date('2026-12-22T12:00:00.000Z')

describe('HIS adapter trust key lifecycle', () => {
  beforeEach(() => vi.clearAllMocks())

  it('accepts only Ed25519 public keys and fingerprints canonical SPKI bytes', () => {
    expect(parseHisAdapterEd25519PublicKey(publicKeyPem).fingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect(() => parseHisAdapterEd25519PublicKey('not a key')).toThrow()
    const { publicKey: rsaKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    expect(() => parseHisAdapterEd25519PublicKey(rsaKey.export({ type: 'spki', format: 'pem' }).toString())).toThrow()
  })

  it('registers new keys as pending and owner-scoped', async () => {
    mocks.create.mockResolvedValue({ keyId: 'proxui-a', status: 'pending', fingerprint })
    await registerHisAdapterTrustKey({ ownerId, actorId, keyId: 'proxui-a', target, publicKeyPem })
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, createdBy: actorId, keyId: 'proxui-a', target, instanceId: target.instanceId,
      fingerprint, status: 'pending', publicKeyPem,
    }))
  })

  it('requires exact fingerprint confirmation for activation and revocation', async () => {
    await expect(activateHisAdapterTrustKey({
      ownerId, actorId, keyId: 'proxui-a', expectedFingerprint: fingerprint,
      confirmation: 'ACTIVATE wrong', now,
    })).rejects.toMatchObject({ code: 'invalid' })
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled()

    mocks.findOne.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ instanceId: target.instanceId, target }) })
    mocks.findOneAndUpdate.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ keyId: 'proxui-a', status: 'active' }) })
    await expect(activateHisAdapterTrustKey({
      ownerId, actorId, keyId: 'proxui-a', expectedFingerprint: fingerprint,
      confirmation: 'ACTIVATE ' + fingerprint, now,
    })).resolves.toMatchObject({ status: 'active' })
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId, keyId: 'proxui-a', fingerprint, status: 'pending' }),
      { $set: { status: 'active', approvedBy: actorId, approvedAt: now } },
      { new: true, runValidators: true },
    )

    mocks.findOneAndUpdate.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ keyId: 'proxui-a', status: 'revoked' }) })
    await expect(revokeHisAdapterTrustKey({
      ownerId, actorId, keyId: 'proxui-a', expectedFingerprint: fingerprint,
      confirmation: 'REVOKE ' + fingerprint, now,
    })).resolves.toMatchObject({ status: 'revoked' })
  })

  it('emergency stop revokes all pending and active keys for one instance atomically', async () => {
    await expect(emergencyRevokeHisAdapterInstance({
      ownerId, actorId, instanceId: 'proxui-1', confirmation: 'STOP wrong', now,
    })).rejects.toMatchObject({ code: 'invalid' })
    expect(mocks.updateMany).not.toHaveBeenCalled()
    mocks.updateMany.mockResolvedValue({ modifiedCount: 2 })
    await expect(emergencyRevokeHisAdapterInstance({
      ownerId, actorId, instanceId: 'proxui-1', confirmation: 'STOP proxui-1', now,
    })).resolves.toMatchObject({ instanceId: 'proxui-1', revokedCount: 2, stoppedAt: now })
    expect(mocks.updateMany).toHaveBeenCalledWith(
      { ownerId, instanceId: 'proxui-1', status: { $in: ['pending', 'active'] } },
      { $set: { status: 'revoked', revokedBy: actorId, revokedAt: now } },
      { runValidators: true },
    )
  })

  it('resolves only active unexpired keys for the exact target and does not cache them', async () => {
    const query = { select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ publicKeyPem }) }
    mocks.findOne.mockReturnValue(query)
    const resolved = await getActiveHisAdapterPublicKey({ ownerId, keyId: 'proxui-a', instanceId: target.instanceId, target, now })
    expect(resolved).toBeDefined()
    expect(mocks.findOne).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, keyId: 'proxui-a', instanceId: target.instanceId,
      'target.serverId': target.serverId, 'target.guestType': target.guestType,
      'target.guestId': target.guestId, 'target.instanceId': target.instanceId, status: 'active',
    }))
    mocks.findOne.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(null) })
    await expect(getActiveHisAdapterPublicKey({ ownerId, keyId: 'proxui-a', instanceId: target.instanceId, target, now }))
      .rejects.toMatchObject({ code: 'revoked' })
  })

  it('never exposes PEM material in the owner key listing', async () => {
    const query = { select: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue([]) }
    mocks.find.mockReturnValue(query)
    await listHisAdapterTrustKeys(ownerId)
    expect(mocks.find).toHaveBeenCalledWith({ ownerId })
    expect(query.select).toHaveBeenCalledWith('-ownerId -createdBy -approvedBy -revokedBy -publicKeyPem')
  })
})
