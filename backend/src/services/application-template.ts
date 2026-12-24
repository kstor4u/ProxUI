import { isIP } from 'node:net'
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
  minimum: z.number().int().refine(Number.isSafeInteger, 'minimum must be a safe integer').optional(),
  maximum: z.number().int().refine(Number.isSafeInteger, 'maximum must be a safe integer').optional(),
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
  if (value.type !== 'string' && (value.minLength !== undefined || value.maxLength !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['minLength'], message: 'Length constraints are only valid for string parameters' })
  }
  if (value.type !== 'integer' && (value.minimum !== undefined || value.maximum !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['minimum'], message: 'Numeric constraints are only valid for integer parameters' })
  }
  if (value.type === 'secret' && value.allowedValues !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['allowedValues'], message: 'Secret parameters cannot declare literal allowed values' })
  }
  if (value.allowedValues?.some((allowed) =>
    (value.type === 'string' && typeof allowed !== 'string')
    || (value.type === 'integer' && (typeof allowed !== 'number' || !Number.isSafeInteger(allowed)))
    || (value.type === 'boolean' && typeof allowed !== 'boolean')
  )) {
    ctx.addIssue({ code: 'custom', path: ['allowedValues'], message: 'Allowed values must match the parameter type' })
  }
  if (value.defaultValue !== undefined) {
    if (value.type === 'string' && typeof value.defaultValue === 'string'
      && ((value.minLength !== undefined && value.defaultValue.length < value.minLength)
        || (value.maxLength !== undefined && value.defaultValue.length > value.maxLength))) {
      ctx.addIssue({ code: 'custom', path: ['defaultValue'], message: 'String default violates length constraints' })
    }
    if (value.type === 'integer' && typeof value.defaultValue === 'number'
      && (!Number.isSafeInteger(value.defaultValue)
        || (value.minimum !== undefined && value.defaultValue < value.minimum)
        || (value.maximum !== undefined && value.defaultValue > value.maximum))) {
      ctx.addIssue({ code: 'custom', path: ['defaultValue'], message: 'Integer default violates numeric constraints' })
    }
    if (value.allowedValues && !value.allowedValues.includes(value.defaultValue)) {
      ctx.addIssue({ code: 'custom', path: ['defaultValue'], message: 'Default value is not in the allowed values' })
    }
  }
})

const hostname = z.string().min(3).max(253).regex(/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i)

const dnsRequirement = z.object({
  hostname,
  recordType: z.enum(['A', 'AAAA', 'CNAME']),
  target: z.string().min(2).max(253).regex(/^[A-Za-z0-9.:-]+$/),
}).strict().superRefine((value, ctx) => {
  if (value.recordType === 'A') {
    const octets = value.target.split('.')
    if (octets.length !== 4 || octets.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) {
      ctx.addIssue({ code: 'custom', path: ['target'], message: 'A record target must be an IPv4 address' })
    }
  } else if (value.recordType === 'AAAA') {
    if (isIP(value.target) !== 6) {
      ctx.addIssue({ code: 'custom', path: ['target'], message: 'AAAA record target must be an IPv6 literal' })
    }
  } else if (!hostname.safeParse(value.target).success) {
    ctx.addIssue({ code: 'custom', path: ['target'], message: 'CNAME target must be a DNS hostname' })
  }
})

export const applicationDeploymentTemplateInputSchema = z.object({
  schemaVersion: z.literal(1),
  templateId: identifier,
  appId: identifier,
  appVersion: z.string().min(1).max(128).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/).refine((value) => value.split('.').every((part) => Number.isSafeInteger(Number(part))), 'Application version components must be safe integers'),
  guestType: z.enum(['qemu', 'lxc']),
  architecture: z.enum(['amd64', 'arm64']),
  resources: z.object({ minimum: resource, recommended: resource }).strict(),
  integrations: z.object({
    dns: z.array(dnsRequirement).max(32),
    tls: z.array(z.object({ hostname, mode: z.enum(['existing', 'externally-managed']), minimumVersion: z.enum(['TLSv1.2', 'TLSv1.3']).optional() }).strict()).max(32),
  }).strict().optional(),
  backupPolicy: z.object({
    required: z.boolean(),
    maxAgeDays: z.number().int().min(1).max(365).optional(),
    minimumArchives: z.number().int().min(1).max(100).optional(),
  }).strict().optional(),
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
    mountPath: z.string().min(2).max(256).regex(/^\/(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+$/),
  }).strict()).max(32),
  dependencies: z.array(z.object({
    appId: identifier,
    versionConstraint: z.string().min(1).max(128).regex(/^(?:\*|(?:\^|~|>=|<=|>|<)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))$/).refine((value) => value === '*' || value.replace(/^(?:\^|~|>=|<=|>|<)/, '').split('.').every((part) => Number.isSafeInteger(Number(part))), 'Dependency version components must be safe integers'),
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
  if (value.backupPolicy?.required && (value.backupPolicy.maxAgeDays === undefined || value.backupPolicy.minimumArchives === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['backupPolicy'], message: 'Required backup policy must declare age and archive count' })
  }
  if (value.backupPolicy && !value.backupPolicy.required && (value.backupPolicy.maxAgeDays !== undefined || value.backupPolicy.minimumArchives !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['backupPolicy'], message: 'Non-required backup policy cannot declare retention requirements' })
  }
  if (new Set(value.parameters.map((item) => item.key)).size !== value.parameters.length) {
    ctx.addIssue({ code: 'custom', path: ['parameters'], message: 'Parameter keys must be unique' })
  }
  if (new Set(value.volumes.map((item) => item.name)).size !== value.volumes.length) {
    ctx.addIssue({ code: 'custom', path: ['volumes'], message: 'Volume names must be unique' })
  }
  if (new Set(value.ports.map((item) => item.name)).size !== value.ports.length) {
    ctx.addIssue({ code: 'custom', path: ['ports'], message: 'Port names must be unique' })
  }
  if (new Set(value.ports.map((item) => item.protocol + ':' + item.guestPort)).size !== value.ports.length) {
    ctx.addIssue({ code: 'custom', path: ['ports'], message: 'Guest port mappings must be unique per protocol' })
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

export type ApplicationTemplateSpec = z.infer<typeof applicationDeploymentTemplateInputSchema>
export type ApplicationTemplateParameterValidation = {
  values: Record<string, string | number | boolean | { secretRef: string }>
  secretKeys: string[]
}

/** Validate runtime values against a template; secret material is never accepted, only opaque references. */
export function validateApplicationTemplateParameters(
  spec: ApplicationTemplateSpec,
  input: unknown,
): ApplicationTemplateParameterValidation {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Template parameter values must be an object')
  const supplied = input as Record<string, unknown>
  if (Object.keys(supplied).length > 100 || JSON.stringify(supplied).length > 16384
    || Object.values(supplied).some((value) => typeof value === 'string' && value.length > 4096)) {
    throw new Error('Template parameter payload exceeds its bounds')
  }
  const definitions = new Map(spec.parameters.map((item) => [item.key, item]))
  const unknown = Object.keys(supplied).filter((key) => !definitions.has(key))
  if (unknown.length) throw new Error('Unknown template parameter')
  const values: ApplicationTemplateParameterValidation['values'] = {}
  const secretKeys: string[] = []
  for (const definition of spec.parameters) {
    let value = supplied[definition.key]
    if (value === undefined) value = definition.defaultValue
    if (value === undefined) {
      if (definition.required) throw new Error('Required template parameter is missing')
      continue
    }
    if (definition.type === 'secret') {
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value as Record<string, unknown>).length !== 1
        || typeof (value as Record<string, unknown>).secretRef !== 'string'
        || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test((value as Record<string, string>).secretRef)) {
        throw new Error('Secret parameters require an opaque secret reference')
      }
      values[definition.key] = { secretRef: (value as Record<string, string>).secretRef }
      secretKeys.push(definition.key)
      continue
    }
    if (definition.type === 'string') {
      if (typeof value !== 'string'
        || (definition.minLength !== undefined && value.length < definition.minLength)
        || (definition.maxLength !== undefined && value.length > definition.maxLength)) {
        throw new Error('Invalid string template parameter')
      }
    } else if (definition.type === 'integer') {
      if (typeof value !== 'number' || !Number.isSafeInteger(value)
        || (definition.minimum !== undefined && value < definition.minimum)
        || (definition.maximum !== undefined && value > definition.maximum)) {
        throw new Error('Invalid integer template parameter')
      }
    } else if (typeof value !== 'boolean') {
      throw new Error('Invalid boolean template parameter')
    }
    if (definition.allowedValues && !definition.allowedValues.some((allowed) => allowed === value)) {
      throw new Error('Template parameter value is not allowed')
    }
    values[definition.key] = value as string | number | boolean
  }
  return {
    values: Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b))),
    secretKeys: secretKeys.sort(),
  }
}
