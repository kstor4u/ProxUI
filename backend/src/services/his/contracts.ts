import { z } from 'zod'

// This is the future API contract only. It is intentionally not mounted on an
// HTTP route until the host agent and its authentication protocol are ready.
// No shell text, executable path, environment variable or arbitrary argument
// can be submitted by a caller.
export const hisServiceIdSchema = z.enum([
  'swag', 'docker', 'files', 'xmrig', 'wireguard', 'node', 'mail',
  'dns', 'monitor', 'ai', 'auth', 'maps', 'proxui', 'crowdsec',
  'portal', 'arr', 'webapps',
])

export const hisOperationSchema = z.enum([
  'status', 'install', 'reconfigure', 'remove',
])

export const hisModeSchema = z.enum([
  'keep', 'run', 'cleanup', 'remove', 'skip',
])

export const hisJobRequestSchema = z.object({
  requestId: z.string().uuid(),
  serviceId: hisServiceIdSchema,
  operation: hisOperationSchema,
  mode: hisModeSchema.optional(),
  // Parameters remain empty until each service has a dedicated typed schema.
  parameters: z.object({}).strict().default({}),
  confirmDestructive: z.boolean().optional(),
}).strict().superRefine((request, context) => {
  const destructive = request.operation === 'remove'
    || request.mode === 'cleanup'
    || request.mode === 'remove'

  if (destructive && request.confirmDestructive !== true) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['confirmDestructive'],
      message: 'Une confirmation explicite est requise pour cette opération destructive.',
    })
  }
})

export type HisJobRequest = z.infer<typeof hisJobRequestSchema>
