import { describe, expect, it, vi } from 'vitest'

vi.mock('./reconciliation-records.js', () => ({ recordHisReconciliationDecision: vi.fn() }))
vi.mock('./orchestration.js', () => ({
  HisOrchestrationError: class HisOrchestrationError extends Error {
    constructor(public readonly code: string, message: string) { super(message) }
  },
}))
import { buildHisReconciliationReceiptFromSignedAdapter } from './signed-receipt-reconciliation.js'

const planTarget = { serverId: '507f1f77bcf86cd799439011', guestType: 'ct' as const, guestId: 114, instanceId: 'proxui-1' }
const receipt = {
  protocolVersion: 2 as const,
  adapterId: 'his-local',
  adapterVersion: '1.2.3',
  nonce: 'c'.repeat(64),
  planDigest: 'a'.repeat(64),
  target: { serverId: planTarget.serverId, guestType: 'lxc' as const, guestId: 114, instanceId: 'proxui-1' },
  effectState: 'verified_complete' as const,
  observedAt: new Date('2026-12-22T12:00:00.000Z'),
  postconditions: [{ id: 'service-ready', status: 'passed' as const, evidenceDigest: 'b'.repeat(64) }],
}

describe('signed HIS receipt reconciliation adapter', () => {
  it('maps signed lxc/qemu target types and postconditions into the V0.6 receipt contract', () => {
    const normalized = buildHisReconciliationReceiptFromSignedAdapter({
      planDigest: 'a'.repeat(64), planTarget, receipt,
    })
    expect(normalized).toEqual({
      schemaVersion: 1,
      planDigest: 'a'.repeat(64),
      target: planTarget,
      effectState: 'verified_complete',
      observedAt: '2026-12-22T12:00:00.000Z',
      checks: [{
        code: 'service-ready', passed: true, detail: 'SHA-256 evidence: ' + 'b'.repeat(64),
      }],
    })
  })

  it('rejects a mismatched digest, server, guest ID or instance ID', () => {
    for (const change of [
      { planDigest: 'c'.repeat(64) },
      { target: { ...receipt.target, serverId: '507f1f77bcf86cd799439012' } },
      { target: { ...receipt.target, guestId: 115 } },
      { target: { ...receipt.target, instanceId: 'other-instance' } },
      { adapterId: 'bad adapter' },
      { adapterVersion: '01.2.3' },
      { nonce: 'not-a-nonce' },
    ]) {
      const altered = { ...receipt, ...change }
      expect(() => buildHisReconciliationReceiptFromSignedAdapter({
        planDigest: 'a'.repeat(64), planTarget, receipt: altered,
      })).toThrow()
    }
  })

  it('requires explicit proof for completed effects but permits a signed not_started receipt shape', () => {
    const notStarted = buildHisReconciliationReceiptFromSignedAdapter({
      planDigest: 'a'.repeat(64), planTarget,
      receipt: { ...receipt, effectState: 'not_started', postconditions: [] },
    })
    expect(notStarted.checks).toEqual([{
      code: 'receipt-state', passed: true,
      detail: 'No postconditions supplied; signed effect state: not_started',
    }])
    const completed = buildHisReconciliationReceiptFromSignedAdapter({
      planDigest: 'a'.repeat(64), planTarget,
      receipt: { ...receipt, postconditions: [] },
    })
    expect(completed.checks[0]?.passed).toBe(false)
  })
})
