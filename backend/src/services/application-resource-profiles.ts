import { z } from 'zod'
import type { ApplicationTemplateSpec } from './application-template.js'

export const applicationResourceProfileSchema = z.enum(['minimal', 'recommended', 'custom'])
export type ApplicationResourceProfile = z.infer<typeof applicationResourceProfileSchema>

const customResourcesSchema = z.object({
  vcpu: z.number().int().min(1).max(256).refine(Number.isSafeInteger),
  memoryMiB: z.number().int().min(128).max(1048576).refine(Number.isSafeInteger),
  diskGiB: z.number().int().min(1).max(1048576).refine(Number.isSafeInteger),
}).strict()

export type ApplicationResourceAllocation = z.infer<typeof customResourcesSchema>

export type ResolvedApplicationResourceProfile = {
  profile: ApplicationResourceProfile
  resources: ApplicationResourceAllocation
}

/**
 * Resolve an operator-selected resource profile without mutating the signed template.
 * Custom allocations may exceed the recommendation, but must satisfy the template's
 * minimum and the global resource ceilings.
 */
export function resolveApplicationResourceProfile(
  declared: ApplicationTemplateSpec['resources'],
  profile: ApplicationResourceProfile,
  custom?: unknown,
): ResolvedApplicationResourceProfile {
  if (profile === 'minimal') {
    if (custom !== undefined) throw new Error('Custom resources are only valid for the custom profile')
    return { profile, resources: { ...declared.minimum } }
  }

  if (profile === 'recommended') {
    if (custom !== undefined) throw new Error('Custom resources are only valid for the custom profile')
    return { profile, resources: { ...declared.recommended } }
  }

  const parsed = customResourcesSchema.safeParse(custom)
  if (!parsed.success) throw new Error('Custom resource allocation is invalid')
  for (const key of ['vcpu', 'memoryMiB', 'diskGiB'] as const) {
    if (parsed.data[key] < declared.minimum[key]) {
      throw new Error('Custom resource allocation is below the declared minimum')
    }
  }
  return { profile, resources: parsed.data }
}
