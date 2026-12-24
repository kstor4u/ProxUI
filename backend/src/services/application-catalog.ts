import { createHash } from 'node:crypto'
import { z } from 'zod'

const identifier = z.string().min(1).max(96).regex(/^[a-z0-9][a-z0-9.-]{0,95}$/)
const version = z.string().min(1).max(128).regex(/^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$/).refine((value) => value.split('.').every((part) => Number.isSafeInteger(Number(part))), 'Version components must be safe integers')
const versionConstraint = z.string().min(1).max(128).regex(/^(?:\\*|(?:\\^|~|>=|<=|>|<)?(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*))$/).refine((value) => value === '*' || value.replace(/^(?:\\^|~|>=|<=|>|<)/, '').split('.').every((part) => Number.isSafeInteger(Number(part))), 'Dependency version components must be safe integers')
const resourceProfile = z.object({
  vcpu: z.number().int().min(1).max(256),
  memoryMiB: z.number().int().min(128).max(1048576),
  diskGiB: z.number().int().min(1).max(1048576),
}).strict()

export const applicationCatalogEntryInputSchema = z.object({
  schemaVersion: z.literal(1),
  appId: identifier,
  version,
  displayName: z.string().trim().min(1).max(120),
  publisher: z.string().trim().min(1).max(120),
  license: z.string().trim().min(1).max(64),
  categories: z.array(z.string().trim().min(1).max(48)).max(20),
  architectures: z.array(z.enum(['amd64', 'arm64'])).min(1).max(2),
  guestTypes: z.array(z.enum(['qemu', 'lxc'])).min(1).max(2),
  resources: z.object({ minimum: resourceProfile, recommended: resourceProfile }).strict(),
  compatibility: z.object({
    minProxmoxVersion: version.optional(),
    maxProxmoxVersionExclusive: version.optional(),
    requiredStorageTypes: z.array(z.string().min(1).max(64)).max(20),
    requiredBridges: z.array(z.string().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/)).max(20),
  }).strict().default({ requiredStorageTypes: [], requiredBridges: [] }),
  dependencies: z.array(z.object({
    appId: identifier,
    versionConstraint,
  }).strict()).max(50),
  documentationUrl: z.string().url().max(2048).refine((value) => {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' && !url.username && !url.password
    } catch { return false }
  }, 'Documentation URL must use HTTPS without embedded credentials'),
  source: z.object({
    kind: z.enum(['his-manifest', 'github-release', 'oci-image', 'apt-package', 'local']),
    locator: z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
}).strict().superRefine((entry, ctx) => {
  for (const key of ['vcpu', 'memoryMiB', 'diskGiB'] as const) {
    if (entry.resources.recommended[key] < entry.resources.minimum[key]) {
      ctx.addIssue({ code: 'custom', path: ['resources', 'recommended', key], message: 'Recommended resources must be at least the minimum' })
    }
  }
  const minimum = entry.compatibility.minProxmoxVersion ? entry.compatibility.minProxmoxVersion.split('.').map(Number) : undefined
  const maximum = entry.compatibility.maxProxmoxVersionExclusive ? entry.compatibility.maxProxmoxVersionExclusive.split('.').map(Number) : undefined
  if (minimum && maximum && (minimum[0]! > maximum[0]! || (minimum[0] === maximum[0] && minimum[1]! > maximum[1]!) || (minimum[0] === maximum[0] && minimum[1] === maximum[1] && minimum[2]! >= maximum[2]!))) {
    ctx.addIssue({ code: 'custom', path: ['compatibility'], message: 'Maximum Proxmox version must be greater than minimum' })
  }
  if (entry.dependencies.some((dependency) => dependency.appId === entry.appId)) {
    ctx.addIssue({ code: 'custom', path: ['dependencies'], message: 'An application cannot depend on itself' })
  }
  const locatorPatterns = {
    'his-manifest': /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
    'github-release': /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
    'oci-image': /^(?:[a-z0-9.-]+\/)?[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]+)?$/,
    'apt-package': /^[a-z0-9][a-z0-9+.-]{0,127}$/,
    local: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
  }
  if (entry.source.locator.includes('://') || entry.source.locator.includes('..') || !locatorPatterns[entry.source.kind].test(entry.source.locator)) {
    ctx.addIssue({ code: 'custom', path: ['source', 'locator'], message: 'Source locator does not match the selected source kind.' })
  }
  if (new Set(entry.dependencies.map((dependency) => dependency.appId)).size !== entry.dependencies.length) {
    ctx.addIssue({ code: 'custom', path: ['dependencies'], message: 'Duplicate dependencies are not allowed' })
  }
})

export function buildApplicationCatalogEntry(input: unknown) {
  const parsed = applicationCatalogEntryInputSchema.parse(input)
  const canonical = JSON.stringify(parsed)
  const definitionDigest = createHash('sha256').update(canonical, 'utf8').digest('hex')
  return {
    ...parsed,
    definitionDigest,
    trustState: 'unverified' as const,
    executionAvailable: false as const,
  }
}
