import { Types } from 'mongoose'
import { HisOperationPlan } from '../../models/HisOperationPlan.js'
import { HisReconciliationRecord } from '../../models/HisReconciliationRecord.js'
import { evaluateHisReconciliation, hisPostconditionReceiptSchema, hisReconciliationDecisionSchema } from './reconciliation.js'
import { HisOrchestrationError } from './orchestration.js'

export async function listHisReconciliationRecords(ownerId: string, planId: string) {
  if (!Types.ObjectId.isValid(ownerId) || !Types.ObjectId.isValid(planId)) throw new HisOrchestrationError('invalid', 'Identifiant de plan invalide.')
  const plan = await HisOperationPlan.findOne({ _id: planId, ownerId }).lean()
  if (!plan) throw new HisOrchestrationError('not_found', 'Plan introuvable.')
  return HisReconciliationRecord.find({ ownerId, planId }).sort({ decidedAt: -1 }).lean()
}

export async function recordHisReconciliationDecision(input: {
  ownerId: string; actorId: string; planId: string; receipt: unknown; decision: unknown
}) {
  if (![input.ownerId, input.actorId, input.planId].every(Types.ObjectId.isValid)) throw new HisOrchestrationError('invalid', 'Identifiant invalide.')
  const plan = await HisOperationPlan.findOne({ _id: input.planId, ownerId: input.ownerId }).lean()
  if (!plan) throw new HisOrchestrationError('not_found', 'Plan introuvable.')
  const receipt = hisPostconditionReceiptSchema.safeParse(input.receipt)
  const decision = hisReconciliationDecisionSchema.safeParse(input.decision)
  if (!receipt.success || !decision.success) throw new HisOrchestrationError('invalid', 'Reçu ou décision de réconciliation invalide.')
  const planData = plan.plan as { target?: { serverId?: string; guestType?: 'ct' | 'vm'; guestId?: number; instanceId?: string } }
  const target = planData.target
  if (!target?.serverId || !target.guestType || !target.guestId || !target.instanceId) throw new HisOrchestrationError('conflict', 'La cible du plan est incomplète.')
  const outcome = evaluateHisReconciliation({ context: { planDigest: plan.planDigest, target: { serverId: target.serverId, guestType: target.guestType, guestId: target.guestId, instanceId: target.instanceId } }, receipt: receipt.data, decision: decision.data })
  if (!outcome.accepted) throw new HisOrchestrationError('blocked', outcome.message)
  const decidedAt = new Date()
  try {
    return await HisReconciliationRecord.create({
      ownerId: input.ownerId, planId: plan._id, planDigest: plan.planDigest,
      target, receipt: receipt.data, decision: decision.data,
      actorId: input.actorId, decidedAt, auditDetail: outcome.auditDetail,
    })
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new HisOrchestrationError('conflict', 'Une décision de réconciliation existe déjà pour ce plan.')
    throw error
  }
}
