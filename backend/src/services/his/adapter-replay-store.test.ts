import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, randomUUID } from 'node:crypto'

const mocks = vi.hoisted(() => ({ requestCreate: vi.fn(), requestFindOne: vi.fn(), receiptCreate: vi.fn() }))
vi.mock('../../models/HisAdapterRequestNonce.js', () => ({ HisAdapterRequestNonce: { create: mocks.requestCreate, findOne: mocks.requestFindOne } }))
vi.mock('../../models/HisAdapterReceipt.js', () => ({ HisAdapterReceipt: { create: mocks.receiptCreate } }))

import { signAdapterPlanRequest, signAdapterReceipt } from '../application-adapter-signatures.js'
import { HisAdapterReplayError, verifyAndConsumeAdapterPlanRequest, verifyAndPersistAdapterReceipt } from './adapter-replay-store.js'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const ownerId = '507f1f77bcf86cd799439011'
const target = { serverId: 'pve-a', guestType: 'lxc' as const, guestId: 114, instanceId: 'proxui-1' }
const now = new Date('2026-12-22T12:00:00.000Z')
const planDigest = 'a'.repeat(64)
const adapterId = 'his-local'
const adapterVersion = '1.2.3'
const nonce = 'b'.repeat(64)
const consumedRequest = (requestId: string) => ({
  ownerId, protocolVersion: 2, requestId, adapterId, adapterVersion, nonce, planDigest, target,
  issuedAt: new Date(now.getTime() - 1000), expiresAt: new Date(now.getTime() + 60000),
})
const query = (value: unknown) => ({ lean: vi.fn().mockResolvedValue(value) })

describe('persistent HIS adapter replay store', () => {
  beforeEach(() => vi.clearAllMocks())

  it('consumes a signed target-bound request ID and nonce exactly once', async () => {
    mocks.requestCreate.mockResolvedValue({ requestId: 'stored' })
    const envelope = signAdapterPlanRequest({
      protocolVersion: 2, kind: 'plan-request', requestId: randomUUID(), nonce,
      issuedAt: new Date(now.getTime() - 1000).toISOString(),
      expiresAt: new Date(now.getTime() + 60000).toISOString(), adapterId, adapterVersion, target, planDigest,
    }, privateKey)
    const result = await verifyAndConsumeAdapterPlanRequest({ ownerId, envelope, publicKey, expectedTarget: target, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now })
    expect(result.requestDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(mocks.requestCreate).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, protocolVersion: 2, requestId: envelope.requestId, adapterId, adapterVersion, nonce: envelope.nonce, planDigest, target,
    }))
    mocks.requestCreate.mockRejectedValueOnce({ code: 11000 })
    await expect(verifyAndConsumeAdapterPlanRequest({ ownerId, envelope, publicKey, expectedTarget: target, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now }))
      .rejects.toMatchObject({ code: 'replay' })
  })

  it('persists a signed receipt only after exact request, target and digest verification', async () => {
    mocks.receiptCreate.mockResolvedValue({ receiptId: 'stored' })
    const requestId = randomUUID()
    mocks.requestFindOne.mockReturnValue(query(consumedRequest(requestId)))
    const receipt = signAdapterReceipt({
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId, nonce,
      observedAt: now.toISOString(), adapterId, adapterVersion, target, planDigest, effectState: 'verified_complete',
      postconditions: [{ id: 'guest-ready', status: 'passed', evidenceDigest: 'c'.repeat(64) }],
    }, privateKey)
    const result = await verifyAndPersistAdapterReceipt({
      ownerId, receipt, publicKey, expectedTarget: target, expectedRequestId: requestId, expectedNonce: nonce, expectedPlanDigest: planDigest, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now,
    })
    expect(result.receipt.effectState).toBe('verified_complete')
    expect(mocks.receiptCreate).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, protocolVersion: 2, receiptId: receipt.receiptId, requestId, nonce, adapterId, adapterVersion, planDigest, target, effectState: 'verified_complete',
    }))
  })

  it('rejects receipts when their originating request was never consumed', async () => {
    const requestId = randomUUID()
    const receipt = signAdapterReceipt({
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId, nonce,
      observedAt: now.toISOString(), adapterId, adapterVersion, target, planDigest,
      effectState: 'not_started', postconditions: [],
    }, privateKey)
    mocks.requestFindOne.mockReturnValue(query(null))
    await expect(verifyAndPersistAdapterReceipt({
      ownerId, receipt, publicKey, expectedTarget: target, expectedRequestId: requestId,
      expectedNonce: nonce, expectedPlanDigest: planDigest, expectedAdapterId: adapterId,
      expectedAdapterVersion: adapterVersion, now,
    })).rejects.toMatchObject({ code: 'invalid' })
    expect(mocks.receiptCreate).not.toHaveBeenCalled()
  })

  it('rejects receipts whose nonce or adapter provenance differs from the consumed request', async () => {
    const requestId = randomUUID()
    const receipt = signAdapterReceipt({
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId, nonce,
      observedAt: now.toISOString(), adapterId, adapterVersion, target, planDigest,
      effectState: 'not_started', postconditions: [],
    }, privateKey)
    mocks.requestFindOne.mockReturnValue(query({ ...consumedRequest(requestId), nonce: 'c'.repeat(64) }))
    await expect(verifyAndPersistAdapterReceipt({
      ownerId, receipt, publicKey, expectedTarget: target, expectedRequestId: requestId,
      expectedNonce: nonce, expectedPlanDigest: planDigest, expectedAdapterId: adapterId,
      expectedAdapterVersion: adapterVersion, now,
    })).rejects.toMatchObject({ code: 'invalid' })
    expect(mocks.receiptCreate).not.toHaveBeenCalled()
  })

  it('rejects duplicate receipts and does not persist target-mismatched receipts', async () => {
    const requestId = randomUUID()
    mocks.requestFindOne.mockReturnValue(query(consumedRequest(requestId)))
    const receipt = signAdapterReceipt({
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId, nonce,
      observedAt: now.toISOString(), adapterId, adapterVersion, target, planDigest, effectState: 'ambiguous', postconditions: [],
    }, privateKey)
    mocks.receiptCreate.mockRejectedValue({ code: 11000 })
    await expect(verifyAndPersistAdapterReceipt({
      ownerId, receipt, publicKey, expectedTarget: target, expectedRequestId: requestId, expectedNonce: nonce, expectedPlanDigest: planDigest, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now,
    })).rejects.toMatchObject({ code: 'replay' })
    expect(mocks.receiptCreate).toHaveBeenCalledTimes(1)
    mocks.receiptCreate.mockClear()
    await expect(verifyAndPersistAdapterReceipt({
      ownerId, receipt, publicKey, expectedTarget: { ...target, guestId: 115 }, expectedRequestId: requestId, expectedNonce: nonce, expectedPlanDigest: planDigest, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now,
    })).rejects.toBeInstanceOf(HisAdapterReplayError)
    expect(mocks.receiptCreate).not.toHaveBeenCalled()
  })
})
