export type ApplicationDeploymentPreviewFreshnessInput = {
  generatedAt: string
  expiresAt: string
  templateDigest: string
  catalogDigest: string
  inventoryDigest: string
  target: { serverId: string; node: string; guestType: 'qemu' | 'lxc'; guestId: number }
  policyDigest: string
  parameterDigest: string
}

export type ApplicationDeploymentPreviewCurrentState = {
  templateDigest: string
  catalogDigest: string
  inventoryDigest: string
  target: { serverId: string; node: string; guestType: 'qemu' | 'lxc'; guestId: number }
  policyDigest: string

  parameterDigest: string
}

export type PreviewStaleReason =
  | 'template_changed'
  | 'catalog_changed'
  | 'inventory_changed'
  | 'target_changed'
  | 'policy_changed'
  | 'parameters_changed'
  | 'expired'

/**
 * Revalidates a preview against the exact state that would be used for approval.
 * This is a pure gate: it never refreshes inventory, mutates a plan or starts a job.
 */
export function evaluateApplicationDeploymentPreviewFreshness(
  preview: ApplicationDeploymentPreviewFreshnessInput,
  current: ApplicationDeploymentPreviewCurrentState,
  now: Date = new Date(),
) {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid preview freshness timestamp')
  const generatedAt = Date.parse(preview.generatedAt)
  const expiresAt = Date.parse(preview.expiresAt)
  if (!Number.isFinite(generatedAt) || !Number.isFinite(expiresAt) || expiresAt <= generatedAt) {
    throw new Error('Invalid preview freshness window')
  }

  const staleReasons: PreviewStaleReason[] = []
  if (preview.templateDigest !== current.templateDigest) staleReasons.push('template_changed')
  if (preview.catalogDigest !== current.catalogDigest) staleReasons.push('catalog_changed')
  if (preview.inventoryDigest !== current.inventoryDigest) staleReasons.push('inventory_changed')
  if (preview.target.serverId !== current.target.serverId
    || preview.target.node !== current.target.node
    || preview.target.guestType !== current.target.guestType
    || preview.target.guestId !== current.target.guestId) staleReasons.push('target_changed')
  if (preview.policyDigest !== current.policyDigest) staleReasons.push('policy_changed')
  if (preview.parameterDigest !== current.parameterDigest) staleReasons.push('parameters_changed')
  if (now.getTime() >= expiresAt) staleReasons.push('expired')

  return {
    status: staleReasons.length === 0 ? 'fresh' as const : 'stale' as const,
    canApprove: staleReasons.length === 0,
    staleReasons,
    generatedAt: new Date(generatedAt).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
    checkedAt: now.toISOString(),
  }
}
