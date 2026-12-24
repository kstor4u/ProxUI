import { api } from './api'

export type ApplicationDeploymentPlan = {
  _id: string
  planDigest: string
  status: 'preview' | 'blocked' | 'invalidated' | 'expired' | 'approved' | 'revoked'
  staleReasons: string[]
  expiresAt: string
  createdAt: string
  approvedAt?: string | null
  approvedDigest?: string | null
  revokedAt?: string | null
  revokedDigest?: string | null
  preview: {
    template: { templateId: string; appId: string; version: string; digest: string }
    target: { serverId: string; node: string; guestType: 'qemu' | 'lxc'; guestId: number }
    desired: {
      guestType: 'qemu' | 'lxc'
      architecture: string
      resourceProfile: 'minimal' | 'recommended' | 'custom'
      allocatedResources: { vcpu: number; memoryMiB: number; diskGiB: number }
      resources: { minimum: { vcpu: number; memoryMiB: number; diskGiB: number }; recommended: { vcpu: number; memoryMiB: number; diskGiB: number } }
      disk: { storageClass: string; sizeGiB: number }
      network: { bridge: string; vlanTag?: number; firewall: boolean }
      ports: Array<{ name: string; protocol: 'tcp' | 'udp'; guestPort: number; hostPort?: number }>
      volumes: Array<{ name: string; storageClass: string; sizeGiB: number; mountPath: string }>
      backupPolicy: { required: boolean; maxAgeDays?: number; minimumArchives?: number } | null
    }
    observed: {
      proxmoxVersion: string | null
      architecture: string | null
      availableVcpu: number | null
      availableMemoryMiB: number | null
      storageClasses: Array<{ id: string; type?: string; availableGiB: number }> | null
      bridges: Array<{ name: string; vlanAware?: boolean }> | null
      guestIdAvailable: boolean | null
      backupPolicyStatus: 'compliant' | 'non_compliant' | 'not_required' | 'unknown'
    }
    inventoryDigest: string
    catalogDigest: string
    policyDigest: string
    parameterDigest: string
    integrationEvidence?: {
      dns: { state: 'passed' | 'blocked' | 'unknown'; observedAt: string; digest: string; records: Array<{ hostname: string; recordType: 'A' | 'AAAA' | 'CNAME'; state: 'passed' | 'blocked' | 'unknown'; observedAt: string; observedValues: string[]; minimumTtlSeconds: number | null }> } | null
      tls: { state: 'passed' | 'blocked' | 'unknown'; observedAt: string; digest: string | null; records: Array<{ hostname: string; state: 'passed' | 'blocked' | 'unknown'; observedAt: string; address: string | null; protocol: string | null; validTo: string | null; fingerprint256: string | null; reason: string }> }
    }
    planDigest: string
    generatedAt: string
    expiresAt: string
    readyForReview: boolean
    checks: Array<{ code: string; state: 'passed' | 'blocked' | 'unknown'; summary: string }>
    dependencyOrder: string[]
    dependencyGraph?: { nodes: string[]; edges: Array<{ from: string; to: string }>; truncated: boolean }
    blockers: string[]
    unknowns: string[]
    effects: string[]
    risks: string[]
    rollback: string[]
    executionAvailable: false
  }
}

export async function listApplicationDeploymentPlans(limit = 20) {
  const response = await api.get<{ plans: ApplicationDeploymentPlan[] }>('/catalog/deployments', { params: { limit } })
  return response.data.plans
}

export async function getApplicationDeploymentPlan(planId: string) {
  const response = await api.get<{ plan: ApplicationDeploymentPlan }>('/catalog/deployments/' + encodeURIComponent(planId))
  return response.data.plan
}

export async function downloadApplicationDeploymentPlanExport(planId: string, format: 'json' | 'markdown') {
  const response = await api.get<Blob>('/catalog/deployments/' + encodeURIComponent(planId) + '/export', {
    params: { format },
    responseType: 'blob',
  })
  const url = URL.createObjectURL(response.data)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'proxui-plan-' + planId + (format === 'json' ? '.json' : '.md')
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export async function createApplicationDeploymentPreview(input: {
  templateId: string
  appVersion: string
  serverId: string
  node: string
  guestId: number
  parameters?: Record<string, unknown>
  resourceProfile?: 'minimal' | 'recommended' | 'custom'
  customResources?: { vcpu: number; memoryMiB: number; diskGiB: number }
}) {
  const response = await api.post<{ plan: ApplicationDeploymentPlan; preview: ApplicationDeploymentPlan['preview']; reused: boolean }>(
    '/catalog/deployments/preview',
    { resourceProfile: input.resourceProfile ?? 'minimal', ...input, idempotencyKey: crypto.randomUUID() },
  )
  return response.data
}

export async function approveApplicationDeploymentPlan(input: {
  planId: string
  expectedPlanDigest: string
  confirmation: string
  parameters?: Record<string, unknown>
}) {
  const response = await api.post<{ plan: ApplicationDeploymentPlan; executionAvailable: false }>(
    '/catalog/deployments/' + encodeURIComponent(input.planId) + '/approve',
    {
      expectedPlanDigest: input.expectedPlanDigest,
      confirmation: input.confirmation,
      parameters: input.parameters ?? {},
    },
  )
  return response.data
}


export type ApplicationDeploymentPlanEvent = {
  _id: string
  type: 'preview.created' | 'preview.reused' | 'preview.invalidated' | 'preview.expired' | 'preview.approved' | 'preview.revoked'
  planDigest: string
  staleReasons: string[]
  occurredAt: string
}

export async function listApplicationDeploymentPlanEvents(planId: string, limit = 50) {
  const response = await api.get<{ events: ApplicationDeploymentPlanEvent[] }>(
    '/catalog/deployments/' + encodeURIComponent(planId) + '/events',
    { params: { limit } },
  )
  return response.data.events
}

export type ApplicationDeploymentBatchPreviewResult = {
  index: number
  guestId?: number
  node?: string
  status: 'created' | 'reused' | 'failed' | 'skipped'
  planId?: string
  planStatus?: ApplicationDeploymentPlan['status']
  planDigest?: string
  reused?: boolean
  blockers?: string[]
  unknowns?: string[]
  error?: string
}

export async function createApplicationDeploymentPreviewBatch(input: {
  templateId: string
  appVersion: string
  serverId: string
  targets: Array<{ node: string; guestId: number }>
  parameters?: Record<string, unknown>
  resourceProfile?: 'minimal' | 'recommended' | 'custom'
  customResources?: { vcpu: number; memoryMiB: number; diskGiB: number }
  stopOnError?: boolean
}) {
  const response = await api.post<{ results: ApplicationDeploymentBatchPreviewResult[]; total: number; created: number; reused: number; failed: number; skipped: number }>(
    '/catalog/deployments/batch-preview',
    {
      stopOnError: input.stopOnError ?? false,
      items: input.targets.map((target) => ({
        templateId: input.templateId,
        appVersion: input.appVersion,
        serverId: input.serverId,
        node: target.node,
        guestId: target.guestId,
        parameters: input.parameters ?? {},
        resourceProfile: input.resourceProfile ?? 'minimal',
        ...(input.customResources ? { customResources: input.customResources } : {}),
        idempotencyKey: crypto.randomUUID(),
      })),
    },
  )
  return response.data
}

export async function revokeApplicationDeploymentPlanApproval(input: {
  planId: string
  expectedPlanDigest: string
  confirmation: string
}) {
  const response = await api.post<{ plan: ApplicationDeploymentPlan; executionAvailable: false }>(
    '/catalog/deployments/' + encodeURIComponent(input.planId) + '/revoke-approval',
    { expectedPlanDigest: input.expectedPlanDigest, confirmation: input.confirmation },
  )
  return response.data
}
