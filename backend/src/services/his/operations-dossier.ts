import { createHash } from 'node:crypto'
import { z } from 'zod'

/** Versioned, redacted operations dossier. Projection is an allowlist: unlisted fields never leave. */
const SECRET_PATTERNS = [
  /-----BEGIN[\s\S]*?(?:-----END[^-]*-----|$)/g,
  /\b(?:bearer|token|password|passwd|secret|apikey|api_key)\b\s*[:=]?\s*\S+/gi,
  /\bPVEAPIToken=\S+/g,
  /\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g,
  /[a-z][a-z0-9+.-]*:\/\/[^\s/@]+:[^\s/@]+@\S*/gi,
]

export function redactDossierText(value: unknown, max = 240): string {
  let text = typeof value === 'string' ? value : ''
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[redacted]')
  return text.replace(/[\u0000-\u001f\u007f<>`]/g, ' ').slice(0, max)
}

const reference = (serverId: unknown) => 'srv-' + createHash('sha256').update(String(serverId), 'utf8').digest('hex').slice(0, 12)
const text = z.string().max(240)
const date = z.string().datetime({ offset: true })

export const hisOperationsDossierSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: date,
  versions: z.object({ proxui: text, his: text.nullable() }).strict(),
  coverage: z.object({
    observations: z.enum(['complete', 'partial']),
    tasks: z.enum(['complete', 'partial']),
    events: z.enum(['complete', 'partial']),
  }).strict(),
  observations: z.array(z.object({ serviceId: text, guestId: z.number(), state: text, observedAt: date }).strict()).max(100),
  tasks: z.array(z.object({ server: text, action: text, vmid: z.number(), status: text, exitStatus: text.nullable(), createdAt: date.nullable() }).strict()).max(100),
  events: z.array(z.object({ source: text, code: text, severity: text, state: text, summary: text, lastObservedAt: date }).strict()).max(100),
}).strict()

export type HisOperationsDossier = z.infer<typeof hisOperationsDossierSchema>

export const DOSSIER_LIMIT = 100
const iso = (value: unknown) => new Date(value as string | Date).toISOString()

export function buildHisOperationsDossier(input: {
  proxuiVersion: string
  observations: any[]
  tasks: any[]
  events: any[]
  generatedAt?: Date
}): HisOperationsDossier {
  // Callers fetch one row beyond the limit so truncation is reported instead of hidden.
  const coverage = (rows: any[]) => rows.length > DOSSIER_LIMIT ? 'partial' as const : 'complete' as const
  return hisOperationsDossierSchema.parse({
    schemaVersion: 1,
    generatedAt: (input.generatedAt ?? new Date()).toISOString(),
    versions: { proxui: redactDossierText(input.proxuiVersion, 32), his: null },
    coverage: { observations: coverage(input.observations), tasks: coverage(input.tasks), events: coverage(input.events) },
    observations: input.observations.slice(0, DOSSIER_LIMIT).map((item) => ({
      serviceId: redactDossierText(item.serviceId, 64), guestId: Number(item.guestId),
      state: redactDossierText(item.state, 32), observedAt: iso(item.observedAt),
    })),
    tasks: input.tasks.slice(0, DOSSIER_LIMIT).map((item) => ({
      server: reference(item.serverId), action: redactDossierText(item.action, 64), vmid: Number(item.vmid),
      status: redactDossierText(item.status, 32), exitStatus: item.exitStatus ? redactDossierText(item.exitStatus) : null,
      createdAt: item.createdAt ? iso(item.createdAt) : null,
    })),
    events: input.events.slice(0, DOSSIER_LIMIT).map((item) => ({
      source: redactDossierText(item.source, 32), code: redactDossierText(item.code, 96),
      severity: redactDossierText(item.severity, 16), state: redactDossierText(item.state, 16),
      summary: redactDossierText(item.summary), lastObservedAt: iso(item.lastObservedAt),
    })),
  })
}

/** An imported dossier is untrusted data: it is validated and summarised, never stored or acted upon. */
export function inspectHisOperationsDossier(input: unknown) {
  const parsed = hisOperationsDossierSchema.safeParse(input)
  if (!parsed.success) return { valid: false as const }
  const dossier = parsed.data
  return {
    valid: true as const,
    trusted: false as const,
    summary: {
      schemaVersion: dossier.schemaVersion,
      generatedAt: dossier.generatedAt,
      coverage: dossier.coverage,
      observations: dossier.observations.length,
      tasks: dossier.tasks.length,
      events: dossier.events.length,
    },
  }
}
