import { describe, expect, it, vi } from 'vitest'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { hisRouter } from './his.js'
import { cancelHisOperationPlan, rejectHisOperationPlan } from '../services/his/orchestration.js'
import { createHisPostconditionReceipt, listHisPostconditionReceipts, markHisPlanAmbiguous, reconcileHisOperationPlan } from '../services/his/reconciliation.js'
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


vi.mock('../services/his/reconciliation.js', () => ({
  createHisPostconditionReceipt: vi.fn(),
  listHisPostconditionReceipts: vi.fn(),
  HisReconciliationError: class HisReconciliationError extends Error {
    constructor(readonly code: string, message: string) { super(message) }
  },
  markHisPlanAmbiguous: vi.fn(),
  reconcileHisOperationPlan: vi.fn(),
}))

vi.mock('../services/his/client.js', () => ({
  getHisAgentStatus: vi.fn(),
  getHisStatusJob: vi.fn(),
  HisAgentClientError: class HisAgentClientError extends Error {
    constructor(readonly code: string, message: string) { super(message) }
  },
  hisStatusServiceIdSchema: { safeParse: (value: string) => ({
    success: ['proxui', 'docker', 'docker-engine', 'docker-apps', 'swag', 'monitor', 'dns', 'mail', 'crowdsec', 'node', 'xmrig', 'ai', 'wireguard'].includes(value),
    data: value,
  }) },
  submitHisStatusJob: vi.fn(),
}))

vi.mock('../services/his/runtime-registry.js', () => ({
  listHisRuntimeEntries: vi.fn(),
}))

vi.mock('../services/his/proxmox-inventory.js', () => ({
  fetchHisProxmoxServerInventories: vi.fn(),
}))

vi.mock('../services/his/runtime-proxmox.js', () => ({
  applyProxmoxGuestObservations: vi.fn((entries: unknown[]) => entries),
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


  it('requires an administrator for ambiguity declaration, postcondition receipts and reconciliation', () => {
    const ambiguous = hisRouter.stack.find(layer => layer.route?.path === '/plans/:planId/mark-ambiguous')
    const postconditions = hisRouter.stack.find(layer => layer.route?.path === '/plans/:planId/postconditions' && layer.route.methods.post)
    const postconditionHistory = hisRouter.stack.find(layer => layer.route?.path === '/plans/:planId/postconditions' && layer.route.methods.get)
    const reconcile = hisRouter.stack.find(layer => layer.route?.path === '/plans/:planId/reconcile')
    expect(ambiguous?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(postconditions?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(postconditionHistory?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(reconcile?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(ambiguous?.route?.stack).toHaveLength(2)
    expect(postconditions?.route?.stack).toHaveLength(2)
    expect(postconditionHistory?.route?.stack).toHaveLength(2)
    expect(reconcile?.route?.stack).toHaveLength(2)
  })

  it('keeps postcondition and reconciliation handlers behind fixed routes', () => {
    expect(hisRouter.stack.find(layer => layer.route?.path === '/plans/:planId/mark-ambiguous')).toBeDefined()
    expect(hisRouter.stack.filter(layer => layer.route?.path === '/plans/:planId/postconditions')).toHaveLength(2)
    expect(hisRouter.stack.find(layer => layer.route?.path === '/plans/:planId/reconcile')).toBeDefined()
    expect(createHisPostconditionReceipt).toBeDefined()
    expect(listHisPostconditionReceipts).toBeDefined()
    expect(markHisPlanAmbiguous).toBeDefined()
    expect(reconcileHisOperationPlan).toBeDefined()
  })

  it('mounts the HIS router in the API', () => {
    const mount = apiRouter.stack.find((layer) => layer.regexp?.toString().includes('his'))
    expect(mount).toBeDefined()
  })
})
