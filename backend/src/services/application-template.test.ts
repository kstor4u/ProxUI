import { describe, expect, it } from 'vitest'
import { applicationDeploymentTemplateInputSchema, buildApplicationDeploymentTemplate, validateApplicationTemplateParameters } from './application-template.js'

const input = () => ({
  schemaVersion: 1,
  templateId: 'paperless-default',
  appId: 'paperless-ngx',
  appVersion: '2.14.7',
  guestType: 'lxc',
  architecture: 'amd64',
  resources: {
    minimum: { vcpu: 2, memoryMiB: 2048, diskGiB: 20 },
    recommended: { vcpu: 4, memoryMiB: 4096, diskGiB: 80 },
  },
  disk: { storageClass: 'ssd-thin', sizeGiB: 80 },
  network: { bridge: 'vmbr0', vlanTag: 20, firewall: true },
  ports: [{ name: 'web', protocol: 'tcp', guestPort: 8000, hostPort: 18000 }],
  volumes: [{ name: 'data', storageClass: 'ssd-thin', sizeGiB: 100, mountPath: '/srv/paperless/data' }],
  dependencies: [{ appId: 'postgresql', versionConstraint: '^16.0.0' }],
  parameters: [
    { key: 'PAPERLESS_URL', type: 'string', required: true, description: 'Public application URL' },
    { key: 'PAPERLESS_SECRET_KEY', type: 'secret', required: true, description: 'Secret key reference' },
    { key: 'PAPERLESS_PORT', type: 'integer', required: false, description: 'HTTP port', defaultValue: 8000, minimum: 1, maximum: 65535 },
  ],
})

describe('declarative application template DSL', () => {
  it('builds a deterministic, unverified and non-executable template', () => {
    const first = buildApplicationDeploymentTemplate(input())
    const second = buildApplicationDeploymentTemplate(input())
    expect(first.specDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(first.specDigest).toBe(second.specDigest)
    expect(first.trustState).toBe('unverified')
    expect(first.executionAvailable).toBe(false)
  })

  it('accepts bounded DNS/TLS requirements and rejects unsafe hostnames or targets', () => {
    const declared = {
      ...input(),
      integrations: {
        dns: [{ hostname: 'paperless.example.com', recordType: 'A', target: '192.0.2.10' }],
        tls: [{ hostname: 'paperless.example.com', mode: 'externally-managed', minimumVersion: 'TLSv1.3' }],
      },
    }
    expect(applicationDeploymentTemplateInputSchema.safeParse(declared).success).toBe(true)
    expect(applicationDeploymentTemplateInputSchema.safeParse({
      ...declared, integrations: { ...declared.integrations, dns: [{ hostname: '*.example.com', recordType: 'A', target: '192.0.2.10' }] },
    }).success).toBe(false)
    expect(applicationDeploymentTemplateInputSchema.safeParse({
      ...declared, integrations: { ...declared.integrations, dns: [{ hostname: 'paperless.example.com', recordType: 'A', target: '192.0.2.999' }] },
    }).success).toBe(false)
    expect(applicationDeploymentTemplateInputSchema.safeParse({
      ...declared, integrations: { ...declared.integrations, dns: [{ hostname: 'paperless.example.com', recordType: 'CNAME', target: 'https://attacker.invalid' }] },
    }).success).toBe(false)
    expect(applicationDeploymentTemplateInputSchema.safeParse({
      ...declared, integrations: { ...declared.integrations, dns: [{ hostname: 'paperless.example.com', recordType: 'AAAA', target: '2001:db8::1' }] },
    }).success).toBe(true)
    expect(applicationDeploymentTemplateInputSchema.safeParse({
      ...declared, integrations: { ...declared.integrations, dns: [{ hostname: 'paperless.example.com', recordType: 'AAAA', target: '::::' }] },
    }).success).toBe(false)
  })

  it('rejects shell, command, script and arbitrary URL injection fields', () => {
    expect(applicationDeploymentTemplateInputSchema.safeParse({ ...input(), command: 'sh -c id' }).success).toBe(false)
    expect(applicationDeploymentTemplateInputSchema.safeParse({ ...input(), script: 'curl | sh' }).success).toBe(false)
    const value = input()
    ;(value.parameters[0] as Record<string, unknown>).url = 'https://attacker.invalid'
    expect(applicationDeploymentTemplateInputSchema.safeParse(value).success).toBe(false)
  })

  it('rejects secret defaults, unsafe mount paths and duplicate parameter or volume names', () => {
    const secretDefault = input()
    ;(secretDefault.parameters as Array<Record<string, unknown>>)[1] = { key: 'SECRET', type: 'secret', required: true, description: 'Secret', defaultValue: 'plaintext' }
    expect(applicationDeploymentTemplateInputSchema.safeParse(secretDefault).success).toBe(false)
    const unsafePath = input()
    unsafePath.volumes[0]!.mountPath = '/srv/../etc'
    expect(applicationDeploymentTemplateInputSchema.safeParse(unsafePath).success).toBe(false)
    const duplicate = input()
    duplicate.parameters.push({ key: 'PAPERLESS_URL', type: 'string', required: false, description: 'Duplicate' })
    expect(applicationDeploymentTemplateInputSchema.safeParse(duplicate).success).toBe(false)
  })


  it('rejects duplicate port names and guest port mappings', () => {
    const duplicateName = input()
    duplicateName.ports.push({ name: 'web', protocol: 'udp', guestPort: 9000, hostPort: 18002 })
    expect(applicationDeploymentTemplateInputSchema.safeParse(duplicateName).success).toBe(false)

    const duplicateGuestPort = input()
    duplicateGuestPort.ports.push({ name: 'web-alt', protocol: 'tcp', guestPort: 8000, hostPort: 18001 })
    expect(applicationDeploymentTemplateInputSchema.safeParse(duplicateGuestPort).success).toBe(false)

    const differentProtocols = input()
    differentProtocols.ports.push({ name: 'web-udp', protocol: 'udp', guestPort: 8000, hostPort: 18000 })
    expect(applicationDeploymentTemplateInputSchema.safeParse(differentProtocols).success).toBe(true)
  })

  it('rejects unsafe integer parameter bounds and defaults', () => {
    for (const patch of [
      { minimum: Number.MAX_SAFE_INTEGER + 1 },
      { maximum: Number.MAX_SAFE_INTEGER + 1 },
      { defaultValue: Number.MAX_SAFE_INTEGER + 1 },
      { allowedValues: [Number.MAX_SAFE_INTEGER + 1] },
    ]) {
      const value = input()
      value.parameters[2] = {
        key: 'PORT',
        type: 'integer',
        required: false,
        description: 'Bounded port',
        ...patch,
      } as typeof value.parameters[number]
      expect(applicationDeploymentTemplateInputSchema.safeParse(value).success).toBe(false)
    }
  })

  it('validates typed values and keeps secret material outside the template payload', () => {
    const spec = applicationDeploymentTemplateInputSchema.parse(input())
    const values = validateApplicationTemplateParameters(spec, {
      PAPERLESS_URL: 'https://paperless.example.test',
      PAPERLESS_SECRET_KEY: { secretRef: 'vault.paperless.secret-key' },
      PAPERLESS_PORT: 8080,
    })
    expect(values.values.PAPERLESS_SECRET_KEY).toEqual({ secretRef: 'vault.paperless.secret-key' })
    expect(values.secretKeys).toEqual(['PAPERLESS_SECRET_KEY'])
  })

  it('rejects a deterministic adversarial corpus of runtime parameter values', () => {
    const spec = applicationDeploymentTemplateInputSchema.parse(input())
    const invalidSecrets: unknown[] = [
      null, false, 0, 'plaintext-secret', [], ['vault.key'],
      {}, { secretRef: '../etc/passwd' }, { secretRef: 'vault.key', extra: 'plaintext' },
      { secretRef: '' }, { secretRef: ' vault.key' }, { secretRef: 'vault/key' },
    ]
    for (let index = 0; index < 128; index += 1) {
      invalidSecrets.push({ secretRef: '../escape-' + index })
    }
    for (const secret of invalidSecrets) {
      expect(() => validateApplicationTemplateParameters(spec, {
        PAPERLESS_URL: 'https://paperless.example.test',
        PAPERLESS_SECRET_KEY: secret,
        PAPERLESS_PORT: 8080,
      })).toThrow()
    }

    const invalidIntegers: unknown[] = [
      null, false, '8080', 'NaN', NaN, Infinity, -Infinity, 1.5,
      Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1, [], {},
    ]
    for (let index = 0; index < 128; index += 1) {
      invalidIntegers.push(Number.MAX_SAFE_INTEGER + 1 + index)
    }
    for (const port of invalidIntegers) {
      expect(() => validateApplicationTemplateParameters(spec, {
        PAPERLESS_URL: 'https://paperless.example.test',
        PAPERLESS_SECRET_KEY: { secretRef: 'vault.paperless.secret-key' },
        PAPERLESS_PORT: port,
      })).toThrow()
    }
  })

  it('rejects raw secret values, unknown keys, missing required values and invalid bounds', () => {
    const spec = applicationDeploymentTemplateInputSchema.parse(input())
    expect(() => validateApplicationTemplateParameters(spec, {
      PAPERLESS_URL: 'https://paperless.example.test', PAPERLESS_SECRET_KEY: 'plaintext',
    })).toThrow()
    expect(() => validateApplicationTemplateParameters(spec, {
      PAPERLESS_URL: 'https://paperless.example.test', PAPERLESS_SECRET_KEY: { secretRef: 'vault.key' }, UNKNOWN: true,
    })).toThrow()
    expect(() => validateApplicationTemplateParameters(spec, {
      PAPERLESS_SECRET_KEY: { secretRef: 'vault.key' },
    })).toThrow()
    expect(() => validateApplicationTemplateParameters(spec, {
      PAPERLESS_URL: 'https://paperless.example.test', PAPERLESS_SECRET_KEY: { secretRef: 'vault.key' }, PAPERLESS_PORT: 70000,
    })).toThrow()
  })

  it('rejects duplicate host ports and undersized resource profiles', () => {
    const ports = input()
    ports.ports.push({ name: 'admin', protocol: 'tcp', guestPort: 9000, hostPort: 18000 })
    expect(applicationDeploymentTemplateInputSchema.safeParse(ports).success).toBe(false)
    const resources = input()
    resources.resources.recommended.memoryMiB = 1024
    expect(applicationDeploymentTemplateInputSchema.safeParse(resources).success).toBe(false)
  })

  it('enforces string length and explicit allowed-value constraints', () => {
    const value = input()
    ;(value.parameters as Array<Record<string, unknown>>)[0] = {
      key: 'PAPERLESS_URL', type: 'string', required: true, description: 'Public URL',
      minLength: 8, maxLength: 32, allowedValues: ['https://paperless.test'],
    }
    const spec = applicationDeploymentTemplateInputSchema.parse(value)
    const valid = { PAPERLESS_URL: 'https://paperless.test', PAPERLESS_SECRET_KEY: { secretRef: 'vault.key' } }
    expect(validateApplicationTemplateParameters(spec, valid).values.PAPERLESS_URL).toBe('https://paperless.test')
    expect(() => validateApplicationTemplateParameters(spec, { ...valid, PAPERLESS_URL: 'short' })).toThrow()
    expect(() => validateApplicationTemplateParameters(spec, { ...valid, PAPERLESS_URL: 'https://other.test' })).toThrow()
  })

  it('rejects unsafe integer values and malformed secret references', () => {
    const value = input()
    ;(value.parameters as Array<Record<string, unknown>>)[2] = {
      key: 'PAPERLESS_PORT', type: 'integer', required: true, description: 'HTTP port',
      minimum: 1, maximum: 65535,
    }
    const spec = applicationDeploymentTemplateInputSchema.parse(value)
    expect(() => validateApplicationTemplateParameters(spec, {
      PAPERLESS_URL: 'https://paperless.example.test',
      PAPERLESS_SECRET_KEY: { secretRef: 'vault.key' },
      PAPERLESS_PORT: Number.MAX_SAFE_INTEGER + 1,
    })).toThrow()
    for (const secretRef of ['../key', 'vault/key', '', 'x'.repeat(129)]) {
      expect(() => validateApplicationTemplateParameters(spec, {
        PAPERLESS_URL: 'https://paperless.example.test',
        PAPERLESS_SECRET_KEY: { secretRef },
        PAPERLESS_PORT: 8000,
      })).toThrow()
    }
  })


  it('rejects constraints that do not match parameter types and invalid defaults', () => {
    const wrongLength = input()
    ;(wrongLength.parameters as Array<Record<string, unknown>>)[2] = {
      key: 'PORT', type: 'integer', required: false, description: 'Port', minLength: 2,
    }
    expect(applicationDeploymentTemplateInputSchema.safeParse(wrongLength).success).toBe(false)

    const wrongNumeric = input()
    ;(wrongNumeric.parameters as Array<Record<string, unknown>>)[0] = {
      key: 'URL', type: 'string', required: false, description: 'URL', minimum: 1,
    }
    expect(applicationDeploymentTemplateInputSchema.safeParse(wrongNumeric).success).toBe(false)

    const invalidDefault = input()
    ;(invalidDefault.parameters as Array<Record<string, unknown>>)[0] = {
      key: 'MODE', type: 'string', required: false, description: 'Mode',
      defaultValue: 'unsafe', allowedValues: ['safe'],
    }
    expect(applicationDeploymentTemplateInputSchema.safeParse(invalidDefault).success).toBe(false)

    const secretAllowed = input()
    ;(secretAllowed.parameters as Array<Record<string, unknown>>)[1] = {
      key: 'SECRET', type: 'secret', required: true, description: 'Secret', allowedValues: ['literal'],
    }
    expect(applicationDeploymentTemplateInputSchema.safeParse(secretAllowed).success).toBe(false)
  })


  it('accepts only versions and dependency constraints supported by the catalog resolver', () => {
    for (const appVersion of ['2.14.7-alpha.1', '2.14.7+build.4', '999999999999999999999.0.0']) {
      expect(applicationDeploymentTemplateInputSchema.safeParse({ ...input(), appVersion }).success).toBe(false)
    }
    for (const versionConstraint of ['^16.0', '>=16.0.0 <17.0.0', 'latest', '==16.0.0', '^999999999999999999999.0.0']) {
      const value = input()
      value.dependencies = [{ appId: 'postgresql', versionConstraint }]
      expect(applicationDeploymentTemplateInputSchema.safeParse(value).success).toBe(false)
    }
    for (const versionConstraint of ['*', '16.0.0', '^16.0.0', '~16.0.0', '>=16.0.0', '<17.0.0']) {
      const value = input()
      value.dependencies = [{ appId: 'postgresql', versionConstraint }]
      expect(applicationDeploymentTemplateInputSchema.safeParse(value).success).toBe(true)
    }
  })

})
