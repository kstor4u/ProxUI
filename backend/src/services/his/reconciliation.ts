import { z } from 'zod'

export const hisPostconditionReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  planDigest: z.string().regex(/^[a-f0-9]{64}$/),
  target: z.object({
    serverId: z.string().regex(/^[a-f0-9]{24}$/),
    guestType: z.enum(['ct', 'vm']),
    guestId: z.number().int().min(1).max(999999999),
    instanceId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9._:-]+$/),
  }).strict(),
  effectState: z.enum(['not_started', 'verified_complete', 'ambiguous']),
  observedAt: z.string().datetime({ offset: true }),
  checks: z.array(z.object({
    code: z.string().min(1).max(64).regex(/^[a-z0-9._-]+$/),
    passed: z.boolean(),
    detail: z.string().max(240),
  }).strict()).min(1).max(32),
}).strict()

export const hisReconciliationDecisionSchema = z.enum([
  'confirm-no-effect',
  'confirm-completed',
  'keep-ambiguous',
])

export type HisPostconditionReceipt = z.infer<typeof hisPostconditionReceiptSchema>
export type HisReconciliationDecision = z.infer<typeof hisReconciliationDecisionSchema>

export interface HisReconciliationContext {
  planDigest: string
  target: HisPostconditionReceipt['target']
}

export type HisReconciliationOutcome = {
  accepted: true
  decision: HisReconciliationDecision
  terminal: boolean
  releaseTargetLock: boolean
  auditDetail: string
} | {
  accepted: false
  code: 'receipt-mismatch' | 'insufficient-proof'
  message: string
}

/** Pure policy: never infer a successful or absent effect from missing evidence. */
export function evaluateHisReconciliation(input: {
  context: HisReconciliationContext
  receipt: unknown
  decision: HisReconciliationDecision
}): HisReconciliationOutcome {
  const parsed = hisPostconditionReceiptSchema.safeParse(input.receipt)
  if (!parsed.success) return { accepted: false, code: 'insufficient-proof', message: 'Reçu de postcondition invalide.' }
  const receipt = parsed.data
  if (receipt.planDigest !== input.context.planDigest ||
      JSON.stringify(receipt.target) !== JSON.stringify(input.context.target)) {
    return { accepted: false, code: 'receipt-mismatch', message: 'Le reçu ne correspond pas au digest et à la cible exacte du plan.' }
  }
  if (input.decision === 'confirm-no-effect' && receipt.effectState !== 'not_started') {
    return { accepted: false, code: 'insufficient-proof', message: 'L’absence d’effet ne peut être confirmée sans reçu not_started.' }
  }
  if (input.decision === 'confirm-completed' &&
      (receipt.effectState !== 'verified_complete' || receipt.checks.some((check) => !check.passed))) {
    return { accepted: false, code: 'insufficient-proof', message: 'La fin ne peut être confirmée que par un reçu verified_complete dont tous les contrôles passent.' }
  }
  return {
    accepted: true,
    decision: input.decision,
    terminal: input.decision !== 'keep-ambiguous',
    releaseTargetLock: input.decision !== 'keep-ambiguous',
    auditDetail: input.decision === 'keep-ambiguous'
      ? 'État ambigu conservé ; verrou de cible maintenu, aucune reprise automatique.'
      : input.decision === 'confirm-no-effect'
        ? 'Absence d’effet confirmée à partir d’un reçu not_started ; aucune relance automatique.'
        : 'Postconditions vérifiées et opération clôturée ; aucune relance automatique.',
  }
}
