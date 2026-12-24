import { describe, expect, it } from 'vitest'
import { applicationDeploymentTemplateInputSchema, validateApplicationTemplateParameters } from './application-template.js'

const templateInput = () => ({
  schemaVersion: 1,
  templateId: 'generated-parameter-template',
  appId: 'generated-service',
  appVersion: '1.2.3',
  guestType: 'lxc',
  architecture: 'amd64',
  resources: {
    minimum: { vcpu: 1, memoryMiB: 512, diskGiB: 8 },
    recommended: { vcpu: 2, memoryMiB: 1024, diskGiB: 16 },
  },
  disk: { storageClass: 'local-lvm', sizeGiB: 16 },
  network: { bridge: 'vmbr0', firewall: true },
  ports: [],
  volumes: [],
  dependencies: [],
  parameters: [
    { key: 'SERVICE_URL', type: 'string', required: true, description: 'Service URL', minLength: 8, maxLength: 128 },
    { key: 'SERVICE_SECRET', type: 'secret', required: true, description: 'Opaque secret reference' },
    { key: 'SERVICE_PORT', type: 'integer', required: true, description: 'Service port', minimum: 1, maximum: 65535 },
  ],
})

function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return state / 0x1_0000_0000
  }
}

describe('generated application template parameter invariants', () => {
  it('accepts generated values inside declared bounds and preserves deterministic normalization', () => {
    const spec = applicationDeploymentTemplateInputSchema.parse(templateInput())
    for (let seed = 1; seed <= 400; seed += 1) {
      const next = random(seed)
      const port = 1 + Math.floor(next() * 65535)
      const suffix = Math.floor(next() * 1_000_000)
      const values = {
        SERVICE_URL: `https://service-${suffix}.example.test`,
        SERVICE_SECRET: { secretRef: `vault.generated-${seed}.key` },
        SERVICE_PORT: port,
      }
      const result = validateApplicationTemplateParameters(spec, values)
      expect(result.values.SERVICE_PORT, `port at seed ${seed}`).toBe(port)
      expect(result.values.SERVICE_URL).toBe(values.SERVICE_URL)
      expect(result.values.SERVICE_SECRET).toEqual(values.SERVICE_SECRET)
      expect(result.secretKeys).toEqual(['SERVICE_SECRET'])
      expect(validateApplicationTemplateParameters(spec, values)).toEqual(result)
    }
  })

  it('rejects generated values outside integer bounds or outside the integer domain', () => {
    const spec = applicationDeploymentTemplateInputSchema.parse(templateInput())
    const invalidPorts: unknown[] = [0, -1, 65536, -65536, 1.1, 65534.9, NaN, Infinity, -Infinity, '443', null, false, {}, []]
    for (let index = 0; index < 256; index += 1) {
      invalidPorts.push(65536 + index, -1 - index, Number.MAX_SAFE_INTEGER + index + 1)
    }
    for (const [index, port] of invalidPorts.entries()) {
      expect(() => validateApplicationTemplateParameters(spec, {
        SERVICE_URL: 'https://service.example.test',
        SERVICE_SECRET: { secretRef: 'vault.service.key' },
        SERVICE_PORT: port,
      }), `invalid port case ${index}`).toThrow()
    }
  })

  it('rejects generated secret references with traversal, separators or invalid characters', () => {
    const spec = applicationDeploymentTemplateInputSchema.parse(templateInput())
    const invalidRefs = ['../secret', 'vault/secret', 'vault\\\\secret', ' vault.secret', 'vault secret', '', 'x'.repeat(129)]
    for (let index = 0; index < 128; index += 1) invalidRefs.push(`../escape-${index}`, `vault/${index}`)
    for (const [index, secretRef] of invalidRefs.entries()) {
      expect(() => validateApplicationTemplateParameters(spec, {
        SERVICE_URL: 'https://service.example.test',
        SERVICE_SECRET: { secretRef },
        SERVICE_PORT: 443,
      }), `invalid secret reference case ${index}`).toThrow()
    }
  })
})
