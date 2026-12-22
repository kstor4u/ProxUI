import { describe, expect, it, vi } from 'vitest'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { hisRouter } from './his.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { cancelHisOperationPlan, getHisOperationPlan, HisOrchestrationError, rejectHisOperationPlan, requestHisPlanExecution } from '../services/his/orchestration.js'
import { submitHisSwagPreflight } from '../services/his/client.js'
import { listHisReconciliationRecords, recordHisReconciliationDecision } from '../services/his/reconciliation-records.js'
import { acknowledgeHisOperatorFinding, listHisOperatorReviews } from '../services/his/operator-reviews.js'
import { listHisOperatorChangeReviews, saveHisOperatorChangeReview } from '../services/his/operator-change-reviews.js'
import { createHisOperatorChangePlanDraft, decideHisOperatorChangePlanDraft, HisOperatorChangePlanDraftError, listHisOperatorChangePlanDrafts } from '../services/his/operator-change-plan-drafts.js'
import { listHisStatusObservations } from '../services/his/status-history.js'
import { listHisBackupPolicies, saveHisBackupPolicy } from '../services/his/backup-policies.js'
import { apiRouter } from './index.js'

vi.mock('../config/env.js', () => ({
  env: {
    HIS_AGENT_URL: '',
    HIS_AGENT_CA_FILE: '',
    HIS_AGENT_CERT_FILE: '',
    HIS_AGENT_KEY_FILE: '',
    HIS_AGENT_ALLOWED_CIDRS: [],
    HOST_NETWORK_SOCKET_PATH: '',
    PROXMOX_ALLOWED_CIDRS: [],
  },
}))

vi.mock('../services/audit/record.js', () => ({ recordAuditEvent: vi.fn() }))

vi.mock('../services/his/orchestration.js', () => ({
  approveHisOperationPlan: vi.fn(),
  cancelHisOperationPlan: vi.fn(),
  createHisOperationPlan: vi.fn(),
  getHisOperationPlan: vi.fn(),
  HisOrchestrationError: class HisOrchestrationError extends Error {
    constructor(readonly code: string, message: string) { super(message) }
  },
  rejectHisOperationPlan: vi.fn(),
  requestHisPlanExecution: vi.fn(),
}))

vi.mock('../services/his/status-history.js', () => ({
  listHisStatusObservations: vi.fn(),
  recordHisStatusObservation: vi.fn(),
}))

vi.mock('../services/his/backup-policies.js', () => ({
  listHisBackupPolicies: vi.fn(),
  saveHisBackupPolicy: vi.fn(),
  hisBackupPolicyInputSchema: { safeParse: (value: unknown) => ({ success: true, data: value }) },
}))

vi.mock('../services/his/operator-change-reviews.js', () => ({
  listHisOperatorChangeReviews: vi.fn(),
  saveHisOperatorChangeReview: vi.fn(),
  hisOperatorChangeReviewInputSchema: { safeParse: (value: unknown) => ({ success: true, data: value }) },
}))

vi.mock('../services/his/operator-change-plan-drafts.js', () => ({
  createHisOperatorChangePlanDraft: vi.fn(),
  decideHisOperatorChangePlanDraft: vi.fn(),
  listHisOperatorChangePlanDrafts: vi.fn(),
  HisOperatorChangePlanDraftError: class HisOperatorChangePlanDraftError extends Error {
    constructor(readonly code: string, message: string) { super(message) }
  },
}))

vi.mock('../services/his/operator-reviews.js', () => ({
  listHisOperatorReviews: vi.fn(),
  acknowledgeHisOperatorFinding: vi.fn(),
  hisOperatorReviewInputSchema: { safeParse: (value: unknown) => ({ success: true, data: value }) },
}))

vi.mock('../services/his/reconciliation-records.js', () => ({
  listHisReconciliationRecords: vi.fn(),
  recordHisReconciliationDecision: vi.fn(),
}))

vi.mock('../services/his/client.js', () => ({
  getHisAgentStatus: vi.fn(),
  getHisStatusJob: vi.fn(),
  getHisSwagPreflightOperation: vi.fn(),
  HisAgentClientError: class HisAgentClientError extends Error {
    constructor(readonly code: string, message: string) { super(message) }
  },
  hisStatusServiceIdSchema: { safeParse: (value: string) => ({
    success: ['proxui', 'docker', 'docker-engine', 'docker-apps', 'swag', 'monitor', 'dns', 'mail', 'crowdsec', 'node', 'xmrig', 'ai', 'wireguard'].includes(value),
    data: value,
  }) },
  submitHisStatusJob: vi.fn(),
  submitHisSwagPreflight: vi.fn(),
}))

vi.mock('../services/his/runtime-registry.js', () => ({
  listHisRuntimeEntries: vi.fn(),
}))

vi.mock('../services/his/proxmox-inventory.js', () => ({
  fetchHisProxmoxServerInventories: vi.fn(),
}))

vi.mock('../services/his/runtime-proxmox.js', () => ({
  applyProxmoxGuestObservations: vi.fn((entries: unknown[]) => entries),
  findExactProxmoxGuestNode: vi.fn(() => undefined),
}))

vi.mock('../services/his/simulation.js', () => ({
  simulateHisInstallSelection: vi.fn(),
}))

describe('HIS routes', () => {
  it('protects the catalogue and simulation API with authentication', () => {
    expect(hisRouter.stack[0]?.handle).toBe(requireAuth)
    const simulation = hisRouter.stack.find((layer) => layer.route?.path === '/simulate')
    expect(simulation?.route?.path).toBe('/simulate')
    expect(simulation?.route?.stack).toHaveLength(1)
  })

  it('exposes the owner-scoped runtime registry as an authenticated read-only route', () => {
    const runtime = hisRouter.stack.find((layer) => layer.route?.path === '/runtime')
    expect((runtime?.route as unknown as { methods?: Record<string, boolean> } | undefined)?.methods?.get).toBe(true)
    expect(runtime?.route?.stack).toHaveLength(1)
  })

  it('exposes Proxmox inventory as an authenticated read-only route', () => {
    const inventory = hisRouter.stack.find((layer) => layer.route?.path === '/inventory')
    expect(inventory?.route?.stack).toHaveLength(1)
  })

  it('requires a persisted administrator for status submission and polling', () => {
    const submit = hisRouter.stack.find((layer) => layer.route?.path === '/services/:serviceId/status')
    const poll = hisRouter.stack.find((layer) => layer.route?.path === '/jobs/:jobId')
    expect(submit?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(poll?.route?.stack[0]?.handle).toBe(requireAdmin)
  })


  it('exposes owner-scoped backup policy reads and administrator-only writes', () => {
    const read = hisRouter.stack.find((layer) => layer.route?.path === '/backup-policies' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.get)
    const write = hisRouter.stack.find((layer) => layer.route?.path === '/backup-policies/:serviceId')
    expect(read?.route?.stack).toHaveLength(1)
    expect(write?.route?.stack[0]?.handle).toBe(requireAdmin)
  })

  it('returns only the current owner backup policies', async () => {
    vi.clearAllMocks()
    const ownerId = '507f1f77bcf86cd799439011'
    const policies = [{ serviceId: 'docker', enabled: true, maxAgeDays: 7, minimumArchives: 2 }]
    vi.mocked(listHisBackupPolicies).mockResolvedValue(policies as never)
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/backup-policies')
    const response = { setHeader: vi.fn(), json: vi.fn() }
    await route?.route?.stack[0]?.handle({ session: { userId: ownerId } } as never, response as never, vi.fn())
    expect(listHisBackupPolicies).toHaveBeenCalledWith(ownerId)
    expect(response.json).toHaveBeenCalledWith({ policies })
  })

  it('saves and audits a strict per-service backup policy', async () => {
    vi.clearAllMocks()
    const ownerId = '507f1f77bcf86cd799439011'
    const policy = { serviceId: 'docker', enabled: true, maxAgeDays: 5, minimumArchives: 4 }
    vi.mocked(saveHisBackupPolicy).mockResolvedValue(policy as never)
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/backup-policies/:serviceId')
    const response = { setHeader: vi.fn(), json: vi.fn() }
    await route?.route?.stack[1]?.handle(
      { session: { userId: ownerId }, params: { serviceId: 'docker' }, body: { enabled: true, maxAgeDays: 5, minimumArchives: 4 } } as never,
      response as never,
      vi.fn(),
    )
    expect(saveHisBackupPolicy).toHaveBeenCalledWith({ ownerId, actorId: ownerId, policy })
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: 'his.backup.policy', targetId: 'docker',
    }))
    await vi.waitFor(() => expect(response.json).toHaveBeenCalledWith({ policy }))
  })

  it('returns operator change review decisions scoped to the current owner', async () => {
    vi.clearAllMocks()
    const ownerId = '507f1f77bcf86cd799439011'
    const reviews = [{ previewId: 'change-preview:route-dns:missing.example.com' }]
    vi.mocked(listHisOperatorChangeReviews).mockResolvedValue(reviews as never)
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/operator-change-reviews' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.get)
    const response = { setHeader: vi.fn(), json: vi.fn() }
    await route?.route?.stack[0]?.handle({ session: { userId: ownerId } } as never, response as never, vi.fn())
    expect(listHisOperatorChangeReviews).toHaveBeenCalledWith(ownerId)
    expect(response.json).toHaveBeenCalledWith({ reviews })
  })

  it('audits administrator change review decisions without infrastructure actions', async () => {
    vi.clearAllMocks()
    const ownerId = '507f1f77bcf86cd799439011'
    const reviewInput = {
      previewId: 'change-preview:route-dns:missing.example.com',
      findingId: 'route-dns:missing.example.com',
      serviceId: 'swag',
      kind: 'dns-record-review',
      decision: 'accepted_for_planning',
      evidence: 'missing.example.com',
      sourceJobId: '11111111-1111-4111-8111-111111111111',
    }
    const review = { ...reviewInput, ownerId, actorId: ownerId }
    vi.mocked(saveHisOperatorChangeReview).mockResolvedValue(review as never)
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/operator-change-reviews' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.post)
    const response = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() }
    await route?.route?.stack[1]?.handle(
      { session: { userId: ownerId }, body: reviewInput } as never,
      response as never,
      vi.fn(),
    )
    expect(saveHisOperatorChangeReview).toHaveBeenCalledWith({ ownerId, actorId: ownerId, review: reviewInput })
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: 'his.operator.change.review',
      targetId: 'swag',
      targetLabel: reviewInput.previewId,
    }))
    await vi.waitFor(() => expect(response.status).toHaveBeenCalledWith(200))
    expect(response.json).toHaveBeenCalledWith({ review })
  })

  it('lists operator change plan drafts scoped to the current owner', async () => {
    vi.clearAllMocks()
    const ownerId = '507f1f77bcf86cd799439011'
    const drafts = [{ previewId: 'change-preview:route-dns:app.example.com', executionAvailable: false }]
    vi.mocked(listHisOperatorChangePlanDrafts).mockResolvedValue(drafts as never)
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/operator-change-plan-drafts' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.get)
    const response = { setHeader: vi.fn(), json: vi.fn() }
    await route?.route?.stack[0]?.handle({ session: { userId: ownerId } } as never, response as never, vi.fn())
    expect(listHisOperatorChangePlanDrafts).toHaveBeenCalledWith(ownerId)
    expect(response.json).toHaveBeenCalledWith({ drafts })
  })

  it('creates and audits a non-executable change plan draft for administrators', async () => {
    vi.clearAllMocks()
    const ownerId = '507f1f77bcf86cd799439011'
    const body = {
      previewId: 'change-preview:route-dns:app.example.com',
      idempotencyKey: 'dns-review-0001',
      proposal: { recordName: 'app.example.com', recordType: 'A', targetValue: '192.0.2.10', ttlSeconds: 300 },
    }
    const draft = { ...body, serviceId: 'swag', kind: 'dns-record-review', planDigest: 'a'.repeat(64), executionAvailable: false }
    vi.mocked(createHisOperatorChangePlanDraft).mockResolvedValue(draft as never)
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/operator-change-plan-drafts' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.post)
    const response = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() }
    await route?.route?.stack[1]?.handle(
      { session: { userId: ownerId }, body } as never, response as never, vi.fn(),
    )
    expect(createHisOperatorChangePlanDraft).toHaveBeenCalledWith({
      ownerId, actorId: ownerId, previewId: body.previewId,
      request: { idempotencyKey: body.idempotencyKey, proposal: body.proposal },
    })
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: 'his.operator.change.plan.draft', targetId: 'swag',
    }))
    await vi.waitFor(() => expect(response.status).toHaveBeenCalledWith(201))
    expect(response.json).toHaveBeenCalledWith({ draft })
  })

  it('audits a digest-bound manual review decision and keeps execution disabled', async () => {
    vi.clearAllMocks()
    const ownerId = '507f1f77bcf86cd799439011'
    const draftId = '507f1f77bcf86cd799439013'
    const body = { planDigest: 'a'.repeat(64), decision: 'approve-for-manual-review', acknowledgeImpacts: true }
    const draft = { serviceId: 'swag', previewId: 'change-preview:route-dns:app.example.com', planDigest: body.planDigest, executionAvailable: false }
    vi.mocked(decideHisOperatorChangePlanDraft).mockResolvedValue(draft as never)
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/operator-change-plan-drafts/:draftId/decision' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.post)
    const response = { setHeader: vi.fn(), json: vi.fn() }
    await route?.route?.stack[1]?.handle(
      { session: { userId: ownerId }, params: { draftId }, body } as never, response as never, vi.fn(),
    )
    expect(decideHisOperatorChangePlanDraft).toHaveBeenCalledWith({ ownerId, actorId: ownerId, draftId, decision: body })
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: 'his.operator.change.plan.decision', targetId: 'swag',
    }))
    await vi.waitFor(() => expect(response.json).toHaveBeenCalledWith({ draft, executionAvailable: false }))
  })

  it('returns operator review history scoped to the current owner', async () => {
    vi.clearAllMocks()
    const ownerId = '507f1f77bcf86cd799439011'
    const reviews = [{ findingId: 'state:docker' }]
    vi.mocked(listHisOperatorReviews).mockResolvedValue(reviews as never)
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/operator-reviews' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.get)
    const response = { setHeader: vi.fn(), json: vi.fn() }
    await route?.route?.stack[0]?.handle(
      { session: { userId: ownerId } } as never,
      response as never,
      vi.fn(),
    )
    expect(listHisOperatorReviews).toHaveBeenCalledWith(ownerId)
    expect(response.json).toHaveBeenCalledWith({ reviews })
  })

  it('audits administrator acknowledgement without invoking any infrastructure action', async () => {
    vi.clearAllMocks()
    const ownerId = '507f1f77bcf86cd799439011'
    const finding = {
      findingId: 'route-cert:app.example.com',
      severity: 'critical',
      serviceId: 'docker',
      message: 'Certificat non couvrant pour une route.',
      detail: 'app.example.com',
      recommendation: 'Vérifier le SAN du certificat.',
    }
    const review = { ...finding, ownerId, actorId: ownerId }
    vi.mocked(acknowledgeHisOperatorFinding).mockResolvedValue(review as never)
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/operator-reviews' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.post)
    const response = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() }
    await route?.route?.stack[1]?.handle(
      { session: { userId: ownerId }, body: finding } as never,
      response as never,
      vi.fn(),
    )
    expect(acknowledgeHisOperatorFinding).toHaveBeenCalledWith({ ownerId, actorId: ownerId, finding })
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: 'his.operator.review',
      targetId: finding.serviceId,
      targetLabel: finding.findingId,
    }))
    await vi.waitFor(() => expect(response.status).toHaveBeenCalledWith(200))
    expect(response.json).toHaveBeenCalledWith({ review })
  })

  it('exposes owner-scoped read-only HIS status history', () => {
    const history = hisRouter.stack.find((layer) => layer.route?.path === '/status-history')
    expect(history?.route?.stack).toHaveLength(1)
    expect(listHisStatusObservations).toBeDefined()
  })


  it('exposes owner-scoped operator review history and administrator-only acknowledgements', () => {
    const list = hisRouter.stack.find((layer) => layer.route?.path === '/operator-reviews' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.get)
    const acknowledge = hisRouter.stack.find((layer) => layer.route?.path === '/operator-reviews' && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.post)
    expect(list?.route?.stack).toHaveLength(1)
    expect(acknowledge?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(listHisOperatorReviews).toBeDefined()
    expect(acknowledgeHisOperatorFinding).toBeDefined()
  })

  it('exposes owner-scoped planning and review routes with administrator approval gates', () => {
    const create = hisRouter.stack.find((layer) => layer.route?.path === '/plans')
    const get = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId')
    const approve = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/approve')
    const reject = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/reject')
    const cancel = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/cancel')
    const execute = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/execute')
    const resume = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/resume')
    expect(create?.route?.stack).toHaveLength(1)
    expect(get?.route?.stack).toHaveLength(1)
    expect(approve?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(reject?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(cancel?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(execute?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(resume?.route?.stack[0]?.handle).toBe(requireAdmin)
  })


  it('keeps execute and resume routes permanently locked with 423', async () => {
    vi.clearAllMocks()
    vi.mocked(requestHisPlanExecution).mockRejectedValue(
      new HisOrchestrationError('execution_disabled', 'Execution is disabled.'),
    )
    const execute = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/execute')
    const resume = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/resume')
    const executeResponse = { status: vi.fn().mockReturnThis(), json: vi.fn() }
    const resumeResponse = { status: vi.fn().mockReturnThis(), json: vi.fn() }
    await execute?.route?.stack[1]?.handle(
      { session: { userId: 'admin-1' }, params: { planId: 'plan-1' } } as never,
      executeResponse as never,
      vi.fn(),
    )
    await resume?.route?.stack[1]?.handle(
      { session: { userId: 'admin-1' }, params: { planId: 'plan-1' } } as never,
      resumeResponse as never,
      vi.fn(),
    )
    await vi.waitFor(() => {
      expect(executeResponse.status).toHaveBeenCalledWith(423)
      expect(resumeResponse.status).toHaveBeenCalledWith(423)
    })
  })

  it('uses the rejection transition instead of cancellation for the reject route', async () => {
    vi.clearAllMocks()
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/reject')
    const handler = route?.route?.stack[1]?.handle
    expect(handler).toBeDefined()
    await handler?.(
      { session: { userId: 'owner-1' }, body: {}, params: { planId: 'plan-1' } } as never,
      { setHeader: vi.fn(), json: vi.fn() } as never,
      vi.fn(),
    )
    expect(rejectHisOperationPlan).toHaveBeenCalledWith('owner-1', 'plan-1')
    expect(cancelHisOperationPlan).not.toHaveBeenCalled()
  })

  it('restricts SWAG preflight request and polling to administrators', () => {
    const submit = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/preflight')
    const poll = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/preflight/:operationId')
    expect(submit?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(poll?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(submit?.route?.stack).toHaveLength(2)
    expect(poll?.route?.stack).toHaveLength(2)
  })

  it('submits preflight only for an approved SWAG reconfigure plan', async () => {
    vi.clearAllMocks()
    vi.mocked(getHisOperationPlan).mockResolvedValue({
      _id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      status: 'approved',
      planDigest: 'b'.repeat(64),
      plan: {
        serviceId: 'swag',
        operation: 'reconfigure',
        target: { serverId: 'cccccccccccccccccccccccc', guestType: 'ct', guestId: 101, instanceId: 'swag-main' },
      },
    } as never)
    vi.mocked(submitHisSwagPreflight).mockResolvedValue({
      operationId: '11111111-1111-4111-8111-111111111111',
      stepId: '22222222-2222-4222-8222-222222222222',
      planId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      planDigest: 'b'.repeat(64),
      manifestSha256: 'c'.repeat(64),
      status: 'preflight_passed',
      createdAt: '2026-12-21T10:00:00.000Z',
      updatedAt: '2026-12-21T10:00:00.000Z',
      receipt: { effectState: 'not_started', receiptCode: 'swag_live_status_running', observedAt: '2026-12-21T10:00:00.000Z' },
    })
    const route = hisRouter.stack.find((layer) => layer.route?.path === '/plans/:planId/preflight')
    const handler = route?.route?.stack[1]?.handle
    const response = { status: vi.fn().mockReturnThis(), setHeader: vi.fn(), json: vi.fn() }
    await handler?.({ session: { userId: 'owner-1' }, body: {}, params: { planId: 'aaaaaaaaaaaaaaaaaaaaaaaa' } } as never, response as never, vi.fn())
    expect(submitHisSwagPreflight).toHaveBeenCalledWith({
      planId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      planDigest: 'b'.repeat(64),
      target: { serverId: 'cccccccccccccccccccccccc', guestType: 'ct', guestId: 101, instanceId: 'swag-main' },
    })
    await vi.waitFor(() => expect(response.status).toHaveBeenCalledWith(200))
  })

  it('restricts pre-production attestation listing and every decision to administrators', () => {
    const routes = [
      ['get', '/preprod-attestations'],
      ['post', '/preprod-attestations'],
      ['post', '/preprod-attestations/:runId/approve'],
      ['post', '/preprod-attestations/:runId/reject'],
      ['post', '/preprod-attestations/:runId/revoke'],
    ] as const
    for (const [method, path] of routes) {
      const route = hisRouter.stack.find((layer) => layer.route?.path === path
        && (layer.route as unknown as { methods?: Record<string, boolean> }).methods?.[method])
      expect(route?.route?.stack[0]?.handle).toBe(requireAdmin)
      expect(route?.route?.stack).toHaveLength(2)
    }
  })

  it('mounts the HIS router in the API', () => {
    const mount = apiRouter.stack.find((layer) => layer.regexp?.toString().includes('his'))
    expect(mount).toBeDefined()
  })
})
