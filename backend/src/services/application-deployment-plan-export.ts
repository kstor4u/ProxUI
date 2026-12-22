import { z } from 'zod'

const planExportSchema = z.object({
  _id: z.string().min(1).max(64),
  planDigest: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(['preview', 'blocked', 'invalidated', 'expired', 'approved', 'revoked']),
  staleReasons: z.array(z.string().max(64)).max(20),
  createdAt: z.union([z.string().datetime(), z.date()]),
  expiresAt: z.union([z.string().datetime(), z.date()]),
  approvedAt: z.union([z.string().datetime(), z.date()]).nullable().optional(),
  approvedDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  revokedAt: z.union([z.string().datetime(), z.date()]).nullable().optional(),
  revokedDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  preview: z.object({
    schemaVersion: z.literal(1),
    template: z.object({
      templateId: z.string().max(96), appId: z.string().max(96), version: z.string().max(128), digest: z.string().regex(/^[a-f0-9]{64}$/),
    }).strict(),
    target: z.object({
      serverId: z.string().max(128), node: z.string().max(128), guestType: z.enum(['qemu', 'lxc']), guestId: z.number().int(),
    }).strict(),
    desired: z.object({
      guestType: z.enum(['qemu', 'lxc']), architecture: z.string().min(1).max(32),
      resources: z.object({
        minimum: z.object({ vcpu: z.number().int().positive(), memoryMiB: z.number().int().positive(), diskGiB: z.number().int().positive() }).strict(),
        recommended: z.object({ vcpu: z.number().int().positive(), memoryMiB: z.number().int().positive(), diskGiB: z.number().int().positive() }).strict(),
      }).strict(),
      disk: z.object({ storageClass: z.string().max(96), sizeGiB: z.number().int().positive() }).strict(),
      network: z.object({ bridge: z.string().max(64), vlanTag: z.number().int().min(1).max(4094).optional(), firewall: z.boolean() }).strict(),
      ports: z.array(z.object({ name: z.string().max(48), protocol: z.enum(['tcp', 'udp']), guestPort: z.number().int().min(1).max(65535), hostPort: z.number().int().min(1).max(65535).optional() }).strict()).max(64),
      volumes: z.array(z.object({ name: z.string().max(48), storageClass: z.string().max(96), sizeGiB: z.number().int().positive(), mountPath: z.string().max(256) }).strict()).max(32),
      backupPolicy: z.object({ required: z.boolean(), maxAgeDays: z.number().int().min(1).max(365).optional(), minimumArchives: z.number().int().min(1).max(100).optional() }).strict().nullable(),
    }).strict(),
    observed: z.object({
      proxmoxVersion: z.string().max(64).nullable(), architecture: z.string().max(32).nullable(),
      availableVcpu: z.number().int().min(0).nullable(), availableMemoryMiB: z.number().int().min(0).nullable(),
      storageClasses: z.array(z.object({ id: z.string().max(64), type: z.string().max(64).optional(), availableGiB: z.number().min(0) }).strict()).max(20).nullable(),
      bridges: z.array(z.object({ name: z.string().max(64), vlanAware: z.boolean().optional() }).strict()).max(50).nullable(),
      guestIdAvailable: z.boolean().nullable(),
      backupPolicyStatus: z.enum(['compliant', 'non_compliant', 'not_required', 'unknown']),
    }).strict(),
    inventoryDigest: z.string().regex(/^[a-f0-9]{64}$/),
    catalogDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    parameterDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    planDigest: z.string().regex(/^[a-f0-9]{64}$/),
    generatedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    checks: z.array(z.object({ code: z.string().max(64), state: z.enum(['passed', 'blocked', 'unknown']), summary: z.string().max(500) }).strict()).max(100),
    blockers: z.array(z.string().max(64)).max(100),
    unknowns: z.array(z.string().max(64)).max(100),
    readyForReview: z.boolean(),
    dependencyOrder: z.array(z.string().max(192)).max(100),
    effects: z.array(z.string().max(500)).max(20),
    risks: z.array(z.string().max(500)).max(20),
    rollback: z.array(z.string().max(500)).max(20),
    executionAvailable: z.literal(false),
  }).strict(),
}).strict()

export type ApplicationDeploymentPlanExportFormat = 'json' | 'markdown'

function dateValue(value: string | Date) {
  return value instanceof Date ? value.toISOString() : value
}
function escapeMarkdown(value: string) {
  return value.replace(/\r?\n/g, ' ').split('').map((character) => '\\`*_{}[]()#+.!|>'.includes(character) ? '\\' + character : character).join('')
}

/** Exports only the whitelisted preview contract; never owner IDs, freshness bindings or secrets. */
export function renderApplicationDeploymentPlanExport(input: unknown, format: ApplicationDeploymentPlanExportFormat) {
  const plan = planExportSchema.parse(input)
  const document = {
    schemaVersion: 1,
    plan: {
      id: plan._id,
      digest: plan.planDigest,
      status: plan.status,
      staleReasons: plan.staleReasons,
      createdAt: dateValue(plan.createdAt),
      expiresAt: dateValue(plan.expiresAt),
      approvedAt: plan.approvedAt ? dateValue(plan.approvedAt) : null,
      approvedDigest: plan.approvedDigest ?? null,
      revokedAt: plan.revokedAt ? dateValue(plan.revokedAt) : null,
      revokedDigest: plan.revokedDigest ?? null,
    },
    application: plan.preview.template,
    target: plan.preview.target,
    desired: plan.preview.desired,
    observed: plan.preview.observed,
    inventoryDigest: plan.preview.inventoryDigest,
    catalogDigest: plan.preview.catalogDigest,
    policyDigest: plan.preview.policyDigest,
    parameterDigest: plan.preview.parameterDigest,
    generatedAt: plan.preview.generatedAt,
    checks: plan.preview.checks,
    blockers: plan.preview.blockers,
    unknowns: plan.preview.unknowns,
    dependencyOrder: plan.preview.dependencyOrder,
    effects: plan.preview.effects,
    risks: plan.preview.risks,
    rollback: plan.preview.rollback,
    executionAvailable: false as const,
  }
  if (format === 'json') return JSON.stringify(document, null, 2)

  const lines = [
    '# ProxUI deployment preview',
    '',
    `- Status: **${document.plan.status}**`,
    `- Plan: \`${document.plan.id}\``,
    `- Digest: \`${document.plan.digest}\``,
    `- Created: ${document.plan.createdAt}`,
    `- Expires: ${document.plan.expiresAt}`,
    '',
    '## Application',
    '',
    `- ID: ${escapeMarkdown(document.application.appId)}`,
    `- Version: ${escapeMarkdown(document.application.version)}`,
    `- Template: ${escapeMarkdown(document.application.templateId)}`,
    '',
    '## Desired state',
    '',
    `- Guest: ${document.desired.guestType.toUpperCase()} · ${escapeMarkdown(document.desired.architecture)}`,
    `- Resources (minimum): ${document.desired.resources.minimum.vcpu} vCPU, ${document.desired.resources.minimum.memoryMiB} MiB RAM, ${document.desired.resources.minimum.diskGiB} GiB disk`,
    `- Resources (recommended): ${document.desired.resources.recommended.vcpu} vCPU, ${document.desired.resources.recommended.memoryMiB} MiB RAM, ${document.desired.resources.recommended.diskGiB} GiB disk`,
    `- Disk: ${escapeMarkdown(document.desired.disk.storageClass)} · ${document.desired.disk.sizeGiB} GiB`,
    `- Network: ${escapeMarkdown(document.desired.network.bridge)} · firewall ${document.desired.network.firewall ? 'enabled' : 'disabled'}`,
    `- Backup required: ${document.desired.backupPolicy?.required ? 'yes' : document.desired.backupPolicy ? 'no' : 'undeclared'}`,
    '',
    '## Observed state',
    '',
    `- Proxmox: ${document.observed.proxmoxVersion ?? 'unknown'}`,
    `- Architecture: ${document.observed.architecture ?? 'unknown'}`,
    `- Capacity: ${document.observed.availableVcpu ?? 'unknown'} vCPU · ${document.observed.availableMemoryMiB ?? 'unknown'} MiB free RAM`,
    `- Guest ID available: ${document.observed.guestIdAvailable === null ? 'unknown' : document.observed.guestIdAvailable ? 'yes' : 'no'}`,
    `- Backup policy status: ${document.observed.backupPolicyStatus}`,
    '',
    '## Target',
    '',
    `- Server: ${escapeMarkdown(document.target.serverId)}`,
    `- Node: ${escapeMarkdown(document.target.node)}`,
    `- Guest: ${document.target.guestType.toUpperCase()} ${document.target.guestId}`,
    '',
    '## Checks',
    '',
    ...document.checks.map((check) => `- **${escapeMarkdown(check.code)}** (${check.state}): ${escapeMarkdown(check.summary)}`),
    '',
    '## Effects',
    '',
    ...document.effects.map((item) => `- ${escapeMarkdown(item)}`),
    '',
    '## Risks',
    '',
    ...document.risks.map((item) => `- ${escapeMarkdown(item)}`),
    '',
    '## Rollback notes',
    '',
    ...document.rollback.map((item) => `- ${escapeMarkdown(item)}`),
    '',
    '> This is a review artifact only. It does not approve or execute a deployment.',
  ]
  return lines.join('\n')
}
