import { api } from './api'

export type ApplicationDeploymentPlan = {
  _id: string
  planDigest: string
  status: 'preview' | 'blocked' | 'invalidated' | 'expired'
  staleReasons: string[]
  expiresAt: string
  createdAt: string
  preview: {
    template: { templateId: string; appId: string; version: string; digest: string }
    target: { serverId: string; node: string; guestType: 'qemu' | 'lxc'; guestId: number }
    generatedAt: string
    expiresAt: string
    readyForReview: boolean
    checks: Array<{ code: string; state: 'passed' | 'blocked' | 'unknown'; summary: string }>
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
