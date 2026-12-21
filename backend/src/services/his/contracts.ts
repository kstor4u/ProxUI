import { z } from 'zod'
import { hisServices } from './catalog.js'

// Future contract only: no route mounts this model and no operation is queued.
// Callers submit typed identities and intent, never commands or arbitrary args.
export const hisServiceIdSchema = z.enum([
  'swag', 'docker', 'files', 'xmrig', 'wireguard', 'node', 'mail',
  'dns', 'monitor', 'ai', 'auth', 'maps', 'proxui', 'crowdsec',
  'portal', 'arr', 'webapps',
])

export const hisOperationSchema = z.enum([
  'status', 'install', 'reconfigure', 'update', 'remove',
])

export const hisModeSchema = z.enum([
  'keep', 'run', 'cleanup', 'remove', 'skip',
])

export const hisJobRequestSchema = z.object({
  requestId: z.string().uuid(),
  serviceId: hisServiceIdSchema,
  operation: hisOperationSchema,
  mode: hisModeSchema.optional(),
  parameters: z.object({}).strict().default({}),
  confirmDestructive: z.boolean().optional(),
}).strict().superRefine((request, context) => {
  const destructive = request.operation === 'remove'
    || request.mode === 'cleanup'
    || request.mode === 'remove'
  if (destructive && request.confirmDestructive !== true) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['confirmDestructive'], message: 'Une confirmation explicite est requise pour cette opération destructive.' })
  }
})

const operationTargetSchema = z.object({
  serverId: z.string().min(1).max(128),
  guestType: z.enum(['ct', 'vm']),
  guestId: z.number().int().min(100).max(999999),
  instanceId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
}).strict()

/** Caller-controlled intent. The server derives risk, preconditions and effects. */
export const hisOperationIntentInputSchema = z.object({
  schemaVersion: z.literal(1),
  intentId: z.string().uuid(),
  serviceId: hisServiceIdSchema,
  operation: z.enum(['install', 'reconfigure', 'update', 'remove']),
  target: operationTargetSchema,
  parameters: z.object({}).strict().default({}),
}).strict()

export type HisOperationIntentInput = z.input<typeof hisOperationIntentInputSchema>

export const hisOperationIntentSchema = hisOperationIntentInputSchema.extend({
  risk: z.enum(['low', 'moderate', 'high', 'destructive']),
  preconditions: z.array(z.enum([
    'target-owned', 'inventory-fresh', 'dependencies-satisfied',
    'target-capacity-available', 'target-not-already-present',
    'runtime-instance-unambiguous', 'installed-version-known', 'backup-reviewed',
  ])).min(1),
  effects: z.array(z.enum([
    'guest-create', 'guest-modify', 'service-install', 'service-reconfigure',
    'service-update', 'service-remove', 'data-delete',
  ])).min(1),
  approval: z.object({ required: z.literal(true), secondConfirmation: z.boolean() }).strict(),
}).strict()

export type HisOperationIntent = z.infer<typeof hisOperationIntentSchema>

/** Build a reviewable intent from the catalogue; this function has no side effects. */
export function buildHisOperationIntent(input: HisOperationIntentInput): HisOperationIntent {
  const parsed = hisOperationIntentInputSchema.parse(input)
  const service = hisServices.find((item) => item.id === parsed.serviceId)
  if (!service || !(service.operations as readonly string[]).includes(parsed.operation)) {
    throw new Error(`Opération ${parsed.operation} non déclarée pour le service ${parsed.serviceId}.`)
  }

  const preconditions: HisOperationIntent['preconditions'] = [
    'target-owned', 'inventory-fresh', 'dependencies-satisfied',
  ]
  const effects: HisOperationIntent['effects'] = []
  if (parsed.operation === 'install') {
    preconditions.push('target-not-already-present')
    if (service.kind !== 'embedded') preconditions.push('target-capacity-available')
    if (service.kind !== 'embedded') effects.push('guest-create')
    effects.push('service-install')
  } else {
    preconditions.push('runtime-instance-unambiguous')
    if (parsed.operation === 'update') {
      preconditions.push('installed-version-known')
      effects.push('service-update')
    } else if (parsed.operation === 'reconfigure') {
      effects.push('guest-modify', 'service-reconfigure')
    } else {
      preconditions.push('backup-reviewed')
      effects.push('service-remove', 'data-delete')
    }
  }

  return hisOperationIntentSchema.parse({
    ...parsed,
    risk: parsed.operation === 'remove' ? 'destructive' : service.risk,
    preconditions,
    effects,
    approval: { required: true, secondConfirmation: parsed.operation === 'remove' },
  })
}

export type HisJobRequest = z.infer<typeof hisJobRequestSchema>
