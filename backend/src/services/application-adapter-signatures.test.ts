import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  signAdapterPlanRequest, signAdapterReceipt, verifyAdapterPlanRequest, verifyAdapterReceipt,
  type SignedAdapterTarget,
} from './application-adapter-signatures.js'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const now = new Date('2026-12-22T12:00:00.000Z')
const target: SignedAdapterTarget = { serverId: 'pve-a', guestType: 'lxc', guestId: 114, instanceId: 'proxui-prod' }
const planDigest = 'a'.repeat(64)
const adapterId = 'his-local'
const adapterVersion = '1.2.3'
const nonce = 'b'.repeat(64)

function request() {
  return signAdapterPlanRequest({
    protocolVersion: 2, kind: 'plan-request', requestId: randomUUID(), nonce,
    issuedAt: new Date(now.getTime() - 1000).toISOString(),
    expiresAt: new Date(now.getTime() + 60000).toISOString(), adapterId, adapterVersion, target, planDigest,
  }, privateKey)
}

describe('signed HIS adapter contracts', () => {
  it('signs and verifies short-lived requests bound to the exact target', () => {
    const envelope = request()
    expect(verifyAdapterPlanRequest(envelope, { publicKey, expectedTarget: target, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now }).planDigest).toBe(planDigest)
    expect(() => verifyAdapterPlanRequest(envelope, {
      publicKey, expectedTarget: { ...target, guestId: 115 }, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now,
    })).toThrow(/target/)
    expect(() => verifyAdapterPlanRequest({ ...envelope, planDigest: 'c'.repeat(64) }, {
      publicKey, expectedTarget: target, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now,
    })).toThrow()
  })

  it('rejects requests signed for a different adapter identity or version', () => {
    const envelope = request()
    expect(() => verifyAdapterPlanRequest(envelope, {
      publicKey, expectedTarget: target, expectedAdapterId: 'other-adapter', expectedAdapterVersion: adapterVersion, now,
    })).toThrow(/another target/)
    expect(() => verifyAdapterPlanRequest(envelope, {
      publicKey, expectedTarget: target, expectedAdapterId: adapterId, expectedAdapterVersion: '2.0.0', now,
    })).toThrow(/another target/)
  })

  it('rejects expired, overlong and future-issued requests', () => {
    const expired = signAdapterPlanRequest({
      protocolVersion: 2, kind: 'plan-request', requestId: randomUUID(), nonce: 'd'.repeat(64),
      issuedAt: new Date(now.getTime() - 120000).toISOString(),
      expiresAt: new Date(now.getTime() - 1000).toISOString(), adapterId, adapterVersion, target, planDigest,
    }, privateKey)
    expect(() => verifyAdapterPlanRequest(expired, { publicKey, expectedTarget: target, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now })).toThrow()
    const tooLong = signAdapterPlanRequest({
      protocolVersion: 2, kind: 'plan-request', requestId: randomUUID(), nonce: 'e'.repeat(64),
      issuedAt: new Date(now.getTime() - 600000).toISOString(),
      expiresAt: new Date(now.getTime() + 60000).toISOString(), adapterId, adapterVersion, target, planDigest,
    }, privateKey)
    expect(() => verifyAdapterPlanRequest(tooLong, { publicKey, expectedTarget: target, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, now })).toThrow()
  })

  it('verifies signed receipts against request, target, digest and atomic replay consumption', async () => {
    const requestId = randomUUID()
    const receipt = signAdapterReceipt({
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId, nonce,
      observedAt: now.toISOString(), adapterId, adapterVersion, target, planDigest, effectState: 'verified_complete',
      postconditions: [{ id: 'service-ready', status: 'passed', evidenceDigest: 'f'.repeat(64) }],
    }, privateKey)
    const consumed = new Set<string>()
    const consumeReceiptId = async (id: string) => {
      if (consumed.has(id)) return false
      consumed.add(id)
      return true
    }
    const options = { publicKey, expectedTarget: target, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, expectedRequestId: requestId, expectedNonce: nonce, expectedPlanDigest: planDigest, now, consumeReceiptId }
    expect((await verifyAdapterReceipt(receipt, options)).effectState).toBe('verified_complete')
    await expect(verifyAdapterReceipt(receipt, options)).rejects.toThrow(/consumed/)
    await expect(verifyAdapterReceipt(receipt, { ...options, expectedRequestId: randomUUID() })).rejects.toThrow()
    await expect(verifyAdapterReceipt(receipt, { ...options, expectedNonce: 'c'.repeat(64) })).rejects.toThrow()
    await expect(verifyAdapterReceipt(receipt, { ...options, expectedTarget: { ...target, serverId: 'pve-b' } })).rejects.toThrow()
  })

  it('rejects receipts from a different adapter identity or version', async () => {
    const requestId = randomUUID()
    const receipt = signAdapterReceipt({
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId, nonce,
      observedAt: now.toISOString(), adapterId, adapterVersion, target, planDigest,
      effectState: 'ambiguous', postconditions: [],
    }, privateKey)
    const consumeReceiptId = async () => true
    const options = { publicKey, expectedTarget: target, expectedRequestId: requestId, expectedNonce: nonce, expectedPlanDigest: planDigest, now, consumeReceiptId }
    await expect(verifyAdapterReceipt(receipt, { ...options, expectedAdapterId: 'other-adapter', expectedAdapterVersion: adapterVersion })).rejects.toThrow()
    await expect(verifyAdapterReceipt(receipt, { ...options, expectedAdapterId: adapterId, expectedAdapterVersion: '2.0.0' })).rejects.toThrow()
  })

  it('requires unique, passing postconditions for verified-complete receipts', () => {
    const base = {
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId: randomUUID(), nonce,
      observedAt: now.toISOString(), adapterId, adapterVersion, target, planDigest, effectState: 'verified_complete',
    }
    expect(() => signAdapterReceipt({ ...base, postconditions: [] }, privateKey)).toThrow()
    expect(() => signAdapterReceipt({ ...base, postconditions: [{ id: 'service-ready', status: 'failed' }] }, privateKey)).toThrow()
    expect(() => signAdapterReceipt({ ...base, postconditions: [
      { id: 'service-ready', status: 'passed', evidenceDigest: 'a'.repeat(64) },
      { id: 'service-ready', status: 'passed', evidenceDigest: 'b'.repeat(64) },
    ] }, privateKey)).toThrow()
    expect(() => signAdapterReceipt({ ...base, postconditions: [
      { id: 'service-ready', status: 'passed', evidenceDigest: 'a'.repeat(64) },
      { id: 'network-ready', status: 'unknown' },
    ] }, privateKey)).toThrow()
  })

  it('bounds receipt postconditions before signing', () => {
    expect(() => signAdapterReceipt({
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId: randomUUID(), nonce,
      observedAt: now.toISOString(), adapterId, adapterVersion, target, planDigest,
      effectState: 'ambiguous',
      postconditions: Array.from({ length: 33 }, (_, index) => ({ id: 'check-' + index, status: 'unknown' })),
    }, privateKey)).toThrow()
  })

  it('rejects stale receipts and unknown postcondition outcomes', async () => {
    const receipt = signAdapterReceipt({
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId: randomUUID(), nonce,
      observedAt: new Date(now.getTime() - 600000).toISOString(), adapterId, adapterVersion, target, planDigest,
      effectState: 'ambiguous', postconditions: [{ id: 'service-ready', status: 'unknown' }],
    }, privateKey)
    await expect(verifyAdapterReceipt(receipt, {
      publicKey, expectedTarget: target, expectedAdapterId: adapterId, expectedAdapterVersion: adapterVersion, expectedRequestId: receipt.requestId, expectedNonce: nonce, expectedPlanDigest: planDigest,
      now, consumeReceiptId: async () => true,
    })).rejects.toThrow(/stale/)
    expect(() => signAdapterReceipt({
      protocolVersion: 2, kind: 'plan-receipt', receiptId: randomUUID(), requestId: randomUUID(), nonce,
      observedAt: now.toISOString(), adapterId, adapterVersion, target, planDigest, effectState: 'ambiguous',
      postconditions: [{ id: 'service-ready', status: 'maybe' }],
    }, privateKey)).toThrow()
  })
})
