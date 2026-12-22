import { createHash } from 'node:crypto'
import { z } from 'zod'

const identifier = z.string().min(1).max(96).regex(/^[a-z0-9][a-z0-9.-]{0,95}$/)
const resource = z.object({
  vcpu: z.number().int().min(1).max(256),
  memoryMiB: z.number().int().min(128).max(1048576),
  diskGiB: z.number().int().min(1).max(1048576),
}).strict()
const parameter = z.object({
  key: z.string().min(1).max(64).regex(/^[A-Za-z][A-Za-z0-9_]*$/),
  type: z.enum(['string', 'integer', 'boolean', 'secret']),
  required: z.boolean(),
  description: z.string().trim().min(1).max(240),
  defaultValue: z.union([z.string().max(512), z.number().int(), z.boolean()]).optional(),
  minLength: z.number().int().min(0).max(512).optional(),
  maxLength: z.number().int().min(1).max(512).optional(),
  minimum: z.number().int().optional(),
  maximum: z.number().int().optional(),
  allowedValues: z.array(z.union([z.string().max(128), z.number().int(), z.boolean()])).max(50).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.type === 'secret' && value.defaultValue !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['defaultValue'], message: 'Secret parameters cannot contain default values' })
  }
  if (value.type === 'string' && value.defaultValue !== undefined && typeof value.defaultValue !== 'string') {
    ctx.addIssue({ code: 'custom', path: ['defaultValue'], message: 'String parameter default must be a string' })
  }
  if (value.type === 'integer' && value.defaultValue !== undefined && typeof value.defaultValue !== 'number') {
    ctx.addIssue({ code: 'custom', path: ['defaultValue'], message: 'Integer parameter default must be a number' })
  }
  if (value.type === 'boolean' && value.defaultValue !== undefined && typeof value.defaultValue !== 'boolean') {
    ctx.addIssue({ code: 'custom', path: ['defaultValue'], message: 'Boolean parameter default must be a boolean' })
  }
  if (value.minLength !== undefined && value.maxLength !== undefined && value.minLength > value.maxLength) {
    ctx.addIssue({ code: 'custom', path: ['maxLength'], message: 'maxLength must be greater than or equal to minLength' })
  }
  if (value.minimum !== undefined && value.maximum !== undefined && value.minimum > value.maximum) {
    ctx.addIssue({ code: 'custom', path: ['maximum'], message: 'maximum must be greater than or equal to minimum' })
  }
})

export const applicationDeploymentTemplateInputSchema = z.object({
  schemaVersion: z.literal(1),
  templateId: identifier,
  appId: identifier,
  appVersion: z.string().min(1).max(128).regex(/^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$/),
  guestType: z.enum(['qemu', 'lxc']),
  architecture: z.enum(['amd64', 'arm64']),
  resources: z.object({ minimum: resource, recommended: resource }).strict(),
  disk: z.object({
    storageClass: identifier,
    sizeGiB: z.number().int().min(1).max(1048576),
  }).strict(),
  network: z.object({
    bridge: z.string().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/),
    vlanTag: z.number().int().min(1).max(4094).optional(),
    firewall: z.boolean(),
  }).strict(),
  ports: z.array(z.object({
    name: z.string().min(1).max(48).regex(/^[a-z][a-z0-9-]*$/),
    protocol: z.enum(['tcp', 'udp']),
    guestPort: z.number().int().min(1).max(65535),
    hostPort: z.number().int().min(1).max(65535).optional(),
  }).strict()).max(64),
  volumes: z.array(z.object({
    name: z.string().min(1).max(48).regex(/^[a-z][a-z0-9-]*$/),
    storageClass: identifier,
    sizeGiB: z.number().int().min(1).max(1048576),
    mountPath: z.string().min(2).max(256).regex(/^\\/(?!.*(?:^|\\/)\\.\\.(?:\\/|$))[A-Za-z0-9._/-]+$/),
  }).strict()).max(32),
  dependencies: z.array(z.object({
    appId: identifier,
    versionConstraint: z.string().min(1).max(128).regex(/^[0-9A-Za-z.*^~<>=| -]+$/),
  }).strict()).max(50),
  parameters: z.array(parameter).max(100),
}).strict().superRefine((value, ctx) => {
  for (const key of ['vcpu', 'memoryMiB', 'diskGiB'] as const) {
    if (value.resources.recommended[key] < value.resources.minimum[key]) {
      ctx.addIssue({ code: 'custom', path: ['resources', 'recommended', key], message: 'Recommended resources must be at least minimum' })
    }
  }
  if (value.disk.sizeGiB < value.resources.minimum.diskGiB) {
    ctx.addIssue({ code: 'custom', path: ['disk', 'sizeGiB'], message: 'Disk allocation must satisfy minimum disk requirements' })
  }
  if (new Set(value.parameters.map((item) => item.key)).size !== value.parameters.length) {
    ctx.addIssue({ code: 'custom', path: ['parameters'], message: 'Parameter keys must be unique' })
  }
  if (new Set(value.volumes.map((item) => item.name)).size !== value.volumes.length) {
    ctx.addIssue({ code: 'custom', path: ['volumes'], message: 'Volume names must be unique' })
  }
  if (new Set(value.ports.filter((item) => item.hostPort).map((item) => item.protocol + ':' + item.hostPort)).size
    !== value.ports.filter((item) => item.hostPort).length) {
    ctx.addIssue({ code: 'custom', path: ['ports'], message: 'Host port mappings must be unique per protocol' })
  }
})

export function buildApplicationDeploymentTemplate(input: unknown) {
  const spec = applicationDeploymentTemplateInputSchema.parse(input)
  const specDigest = createHash('sha256').update(JSON.stringify(spec), 'utf8').digest('hex')
  return {
    schemaVersion: 1 as const,
    templateId: spec.templateId,
    appId: spec.appId,
    appVersion: spec.appVersion,
    spec,
    specDigest,
    trustState: 'unverified' as const,
    executionAvailable: false as const,
  }
}
