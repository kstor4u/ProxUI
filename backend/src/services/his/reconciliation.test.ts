import { describe, expect, it } from 'vitest'
import { evaluateHisReconciliation, type HisPostconditionReceipt } from './reconciliation.js'

const context = {
  planDigest: 'a'.repeat(64),
  target: { serverId: 'b'.repeat(24), guestType: 'ct' as const, guestId: 101, instanceId: 'swag-main' },
}
const receipt = (effectState: HisPostconditionReceipt['effectState']): HisPostconditionReceipt => ({
  schemaVersion: 1,
  planDigest: context.planDigest,
  target: context.target,
  effectState,
  observedAt: '2026-12-21T20:00:00.000Z',
  checks: [{ code: 'service.running', passed: true, detail: 'Service observé.' }],
})

describe('HIS reconciliation policy', () => {
  it('accepts a not_started receipt to confirm no effect and release the lock', () => {
    expect(evaluateHisReconciliation({ context, receipt: receipt('not_started'), decision: 'confirm-no-effect' })).toMatchObject({ accepted: true, terminal: true, releaseTargetLock: true })
  })
  it('accepts verified postconditions only when every check passes', () => {
    expect(evaluateHisReconciliation({ context, receipt: receipt('verified_complete'), decision: 'confirm-completed' })).toMatchObject({ accepted: true, terminal: true, releaseTargetLock: true })
    const failed = { ...receipt('verified_complete'), checks: [{ code: 'service.running', passed: false, detail: 'Absent.' }] }
    expect(evaluateHisReconciliation({ context, receipt: failed, decision: 'confirm-completed' })).toMatchObject({ accepted: false, code: 'insufficient-proof' })
  })
  it('keeps ambiguous targets locked and never schedules a retry', () => {
    expect(evaluateHisReconciliation({ context, receipt: receipt('ambiguous'), decision: 'keep-ambiguous' })).toMatchObject({ accepted: true, terminal: false, releaseTargetLock: false })
  })
  it('rejects a receipt for another digest or target', () => {
    expect(evaluateHisReconciliation({ context, receipt: { ...receipt('not_started'), planDigest: 'c'.repeat(64) }, decision: 'confirm-no-effect' })).toMatchObject({ accepted: false, code: 'receipt-mismatch' })
    expect(evaluateHisReconciliation({ context, receipt: { ...receipt('not_started'), target: { ...context.target, guestId: 102 } }, decision: 'confirm-no-effect' })).toMatchObject({ accepted: false, code: 'receipt-mismatch' })
  })
  it('does not infer no effect from an ambiguous receipt', () => {
    expect(evaluateHisReconciliation({ context, receipt: receipt('ambiguous'), decision: 'confirm-no-effect' })).toMatchObject({ accepted: false, code: 'insufficient-proof' })
  })
  it('rejects unknown fields and malformed receipts', () => {
    expect(evaluateHisReconciliation({ context, receipt: { ...receipt('not_started'), command: 'anything' }, decision: 'confirm-no-effect' })).toMatchObject({ accepted: false, code: 'insufficient-proof' })
  })
})
