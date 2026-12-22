import { z } from 'zod'

const planExportSchema = z.object({
  _id: z.string().min(1).max(64),
  planDigest: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(['preview', 'blocked', 'invalidated', 'expired', 'approved']),
  staleReasons: z.array(z.string().max(64)).max(20),
  createdAt: z.union([z.string().datetime(), z.date()]),
  expiresAt: z.union([z.string().datetime(), z.date()]),
  approvedAt: z.union([z.string().datetime(), z.date()]).nullable().optional(),
  approvedDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  preview: z.object({
    schemaVersion: z.literal(1),
    template: z.object({
      templateId: z.string().max(96), appId: z.string().max(96), version: z.string().max(128), digest: z.string().regex(/^[a-f0-9]{64}$/),
    }).strict(),
    target: z.object({
      serverId: z.string().max(128), node: z.string().max(128), guestType: z.enum(['qemu', 'lxc']), guestId: z.number().int(),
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
    },
    application: plan.preview.template,
    target: plan.preview.target,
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
