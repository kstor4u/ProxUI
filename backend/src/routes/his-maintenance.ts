import { Router, type Response } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { HisMaintenancePlanError } from '../services/his/maintenance-plan.js'
import { approveHisMaintenancePlan, createHisMaintenancePlan, listHisMaintenancePlans } from '../services/his/maintenance-plans.js'

/** Planning and approval only: there is deliberately no execute, install, update or remove route. */
export const hisMaintenanceRouter = Router()
hisMaintenanceRouter.use(requireAuth)

const requestSchema = z.object({
  instanceId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
  sourceKind: z.enum(['github-release', 'oci-registry']),
  sourceId: z.string().min(1).max(200),
}).strict()
const approvalSchema = z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict()

function fail(res: Response, error: unknown) {
  if (!(error instanceof HisMaintenancePlanError)) throw error
  const status = { not_found: 404, not_applicable: 422, conflict: 409, invalid: 400 }[error.code]
  res.status(status).json({ error: error.message })
}

hisMaintenanceRouter.get('/', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json({ plans: await listHisMaintenancePlans(req.session.userId!), executionAvailable: false })
}))

hisMaintenanceRouter.post('/', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = requestSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Demande de plan invalide.' }); return }
  try {
    const plan = await createHisMaintenancePlan(req.session.userId!, parsed.data)
    await recordAuditEvent(req, { action: 'his.maintenance.plan', targetType: 'service', targetId: parsed.data.instanceId, targetLabel: parsed.data.instanceId })
    res.status(201).json({ plan })
  } catch (error) { fail(res, error) }
}))

hisMaintenanceRouter.post('/:planId/approve', requireAdmin, asyncHandler(async (req, res) => {
  const parsed = approvalSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Approbation invalide.' }); return }
  try {
    const plan = await approveHisMaintenancePlan(req.session.userId!, req.params.planId, parsed.data.digest)
    await recordAuditEvent(req, { action: 'his.maintenance.approve', targetType: 'service', targetId: req.params.planId, details: { digest: parsed.data.digest } })
    res.json({ plan })
  } catch (error) { fail(res, error) }
}))
