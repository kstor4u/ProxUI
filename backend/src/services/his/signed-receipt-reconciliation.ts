import { Types } from 'mongoose'
import { HisAdapterReceipt } from '../../models/HisAdapterReceipt.js'
import { HisOperationPlan } from '../../models/HisOperationPlan.js'
import { recordHisReconciliationDecision } from './reconciliation-records.js'
import { HisOrchestrationError } from './orchestration.js'
import { hisReconciliationDecisionSchema } from './reconciliation.js'

export function buildHisReconciliationReceiptFromSignedAdapter(input: {
  planDigest: string
  planTarget: { serverId: string; guestType: 'ct' | 'vm'; guestId: number; instanceId: string }
  receipt: {
    protocolVersion: 2
    adapterId: string
    adapterVersion: string
    nonce: string
    planDigest: string
    target: { serverId: string; guestType: 'qemu' | 'lxc'; guestId: number; instanceId: string }
    effectState: 'not_started' | 'verified_complete' | 'ambiguous'
    observedAt: Date
    postconditions: Array<{ id: string; status: 'passed' | 'failed' | 'unknown'; evidenceDigest?: string }>
  }
}) {
  const guestType = input.receipt.target.guestType === 'qemu' ? 'vm' : 'ct'
  const target = {
    serverId: input.receipt.target.serverId,
    guestType,
    guestId: input.receipt.target.guestId,
    instanceId: input.receipt.target.instanceId,
  }
  if (input.receipt.protocolVersion !== 2
    || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(input.receipt.adapterId)
    || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(input.receipt.adapterVersion)
    || !/^[a-f0-9]{64}$/.test(input.receipt.nonce)
    || input.receipt.planDigest !== input.planDigest
    || target.serverId !== input.planTarget.serverId
    || target.guestType !== input.planTarget.guestType
    || target.guestId !== input.planTarget.guestId
    || target.instanceId !== input.planTarget.instanceId
    || !Number.isFinite(input.receipt.observedAt.getTime())) {
    throw new HisOrchestrationError('conflict', 'Le reçu signé ne correspond pas au digest ou à la cible exacte du plan.')
  }
  const checks = input.receipt.postconditions.length
    ? input.receipt.postconditions.map((postcondition) => ({
      code: postcondition.id,
      passed: postcondition.status === 'passed',
      detail: postcondition.evidenceDigest
        ? 'SHA-256 evidence: ' + postcondition.evidenceDigest
        : 'Signed adapter postcondition: ' + postcondition.status,
    }))
    : [{
      code: 'receipt-state',
      passed: input.receipt.effectState === 'not_started',
      detail: 'No postconditions supplied; signed effect state: ' + input.receipt.effectState,
    }]
  return {
    schemaVersion: 1 as const,
    planDigest: input.receipt.planDigest,
    target,
    effectState: input.receipt.effectState,
    observedAt: input.receipt.observedAt.toISOString(),
    checks,
  }
}

/** Reconcile only a receipt that was previously signature-verified and persisted by the replay store. */
export async function reconcilePersistedSignedAdapterReceipt(input: {
  ownerId: string
  actorId: string
  planId: string
  receiptId: string
  decision: unknown
}) {
  if (![input.ownerId, input.actorId, input.planId].every(Types.ObjectId.isValid)
    || !/^[0-9a-f-]{36}$/.test(input.receiptId)
    || !hisReconciliationDecisionSchema.safeParse(input.decision).success) {
    throw new HisOrchestrationError('invalid', 'Paramètres de réconciliation du reçu signé invalides.')
  }
  const [plan, receipt] = await Promise.all([
    HisOperationPlan.findOne({ _id: input.planId, ownerId: input.ownerId }).lean(),
    HisAdapterReceipt.findOne({ ownerId: input.ownerId, receiptId: input.receiptId }).lean(),
  ])
  if (!plan) throw new HisOrchestrationError('not_found', 'Plan HIS introuvable.')
  if (!receipt) throw new HisOrchestrationError('not_found', 'Reçu signé vérifié introuvable.')
  if (receipt.protocolVersion !== 2) throw new HisOrchestrationError('conflict', 'Seuls les reçus signés du protocole v2 peuvent être réconciliés.')
  const planData = plan.plan as { target?: { serverId?: string; guestType?: 'ct' | 'vm'; guestId?: number; instanceId?: string } }
  const planTarget = planData.target
  if (!planTarget?.serverId || !planTarget.guestType || !planTarget.guestId || !planTarget.instanceId) {
    throw new HisOrchestrationError('conflict', 'La cible du plan HIS est incomplète.')
  }
  const normalizedReceipt = buildHisReconciliationReceiptFromSignedAdapter({
    planDigest: plan.planDigest,
    planTarget: {
      serverId: planTarget.serverId, guestType: planTarget.guestType,
      guestId: planTarget.guestId, instanceId: planTarget.instanceId,
    },
    receipt: {
      protocolVersion: receipt.protocolVersion,
      adapterId: receipt.adapterId,
      adapterVersion: receipt.adapterVersion,
      nonce: receipt.nonce,
      planDigest: receipt.planDigest,
      target: receipt.target,
      effectState: receipt.effectState,
      observedAt: receipt.observedAt,
      postconditions: receipt.postconditions,
    },
  })
  return recordHisReconciliationDecision({
    ownerId: input.ownerId, actorId: input.actorId, planId: input.planId,
    receipt: normalizedReceipt, decision: input.decision,
  })
}
