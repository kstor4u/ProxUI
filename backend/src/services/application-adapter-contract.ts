import { createHash } from 'node:crypto'
import { z } from 'zod'

const identifier = z.string().min(1).max(96).regex(/^[a-z0-9][a-z0-9.-]{0,95}$/)
const semver = z.string().max(128).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/)

export const applicationAdapterManifestSchema = z.object({
  schemaVersion: z.literal(1),
  adapterId: identifier,
  version: semver,
  provider: z.literal('his'),
  mode: z.enum(['status-only', 'plan-only', 'declarative']),
  capabilities: z.array(z.enum(['status', 'inspect', 'plan', 'prepare', 'apply', 'verify', 'rollback'])).min(1).max(7),
  target: z.object({
    serverId: z.string().min(1).max(128),
    guestType: z.enum(['qemu', 'lxc']),
    guestId: z.number().int().min(100).max(999999999),
  }).strict(),
}).strict().superRefine((manifest, ctx) => {
  if (new Set(manifest.capabilities).size !== manifest.capabilities.length) {
    ctx.addIssue({ code: 'custom', path: ['capabilities'], message: 'Adapter capabilities must be unique' })
  }
  if (!manifest.capabilities.includes('status')) {
    ctx.addIssue({ code: 'custom', path: ['capabilities'], message: 'Every HIS adapter must expose status' })
  }
  if (manifest.mode === 'status-only' && manifest.capabilities.some((capability) => capability !== 'status')) {
    ctx.addIssue({ code: 'custom', path: ['capabilities'], message: 'Status-only adapters may expose only status' })
  }
  if (manifest.mode === 'plan-only' && (!manifest.capabilities.includes('plan') || manifest.capabilities.some((capability) => capability === 'apply' || capability === 'rollback'))) {
    ctx.addIssue({ code: 'custom', path: ['capabilities'], message: 'Plan-only adapters must expose plan' })
  }
})

export type ApplicationAdapterManifest = z.infer<typeof applicationAdapterManifestSchema>

/**
 * Build a versioned declaration for future adapter work. Mutating capabilities
 * are recorded for review only; they are never exposed as available operations.
 */
export function buildApplicationAdapterDeclaration(input: unknown) {
  const manifest = applicationAdapterManifestSchema.parse(input)
  const normalized = { ...manifest, capabilities: [...manifest.capabilities].sort() }
  const declaredMutations = normalized.capabilities.filter((capability) => capability === 'apply' || capability === 'rollback')
  const availableCapabilities = normalized.capabilities.filter((capability) =>
    capability === 'status' || capability === 'inspect' || capability === 'plan' || capability === 'prepare' || capability === 'verify')
  const manifestDigest = createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex')
  return {
    ...normalized,
    manifestDigest,
    declaredCapabilities: normalized.capabilities,
    availableCapabilities,
    deferredCapabilities: declaredMutations,
    executionAvailable: false as const,
    mutatingCapabilities: [] as const,
    safety: {
      shellAccess: false as const,
      remoteCommandExecution: false as const,
      secretMaterialAccess: false as const,
      mutationDispatchAvailable: false as const,
      requiresHumanApprovalForFutureMutation: true as const,
    },
  }
}

/**
 * Validate and normalize a non-mutating HIS adapter declaration.
 * The returned descriptor intentionally cannot advertise apply or rollback.
 */
export function buildHisPlanOnlyAdapterDescriptor(input: unknown) {
  const manifest = applicationAdapterManifestSchema.parse(input)
  if (manifest.mode === 'declarative' || manifest.capabilities.some((capability) => capability === 'apply' || capability === 'rollback')) {
    throw new Error('Mutating declarations are not valid for the HIS plan-only adapter')
  }
  const normalized = { ...manifest, capabilities: [...manifest.capabilities].sort() }
  const manifestDigest = createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex')
  return {
    ...normalized,
    protocolVersion: 2 as const,
    manifestDigest,
    readOnlyCapabilities: normalized.capabilities,
    executionAvailable: false as const,
    mutatingCapabilities: [] as const,
    safety: {
      shellAccess: false as const,
      remoteCommandExecution: false as const,
      secretMaterialAccess: false as const,
      prepareMutatesTarget: false as const,
      verifyMutatesTarget: false as const,
      requiresHumanApprovalForFutureMutation: true as const,
    },
  }
}
