import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { hisServices } from './catalog.js'
import { hisServiceIdSchema } from './contracts.js'

const schemaText = readFileSync(new URL('../../../../installer/core/04-answers-schema.sh', import.meta.url), 'utf8')
const configText = readFileSync(new URL('../../../../installer/core/00-config.sh', import.meta.url), 'utf8')
const answerKeys = new Set(
  [...schemaText.matchAll(/^V\^[^^]+\^([A-Z][A-Z0-9_]*)\^/gm)].map((match) => match[1]),
)

function configuredDefault(key: string): string | undefined {
  const line = configText.split('\n').find((entry) => new RegExp('^' + key + '=').test(entry))
  if (!line) return undefined
  const match = line.match(/^[A-Z][A-Z0-9_]*=(?:"([^"]*)"|'([^']*)'|([^\s#]+))/)
  if (!match) return undefined
  return match[1] ?? match[2] ?? match[3] ?? ''
}

describe('HIS service catalogue', () => {
  it('provides complete discovery and impact metadata for every service', () => {
    const categories = new Set(['network', 'platform', 'storage', 'security', 'monitoring', 'compute', 'communication', 'media', 'productivity'])
    const resourceDemands = new Set(['low', 'moderate', 'high', 'variable'])
    const networkExposures = new Set(['internal', 'vpn', 'public', 'embedded', 'variable'])
    for (const service of hisServices) {
      expect(categories.has(service.category), service.id + ': category').toBe(true)
      expect(service.tags.length, service.id + ': tags').toBeGreaterThan(0)
      expect(service.prerequisites.every((id) => hisServices.some((candidate) => candidate.id === id)), service.id + ': prerequisites').toBe(true)
      expect(resourceDemands.has(service.resourceDemand), service.id + ': resource demand').toBe(true)
      expect(networkExposures.has(service.networkExposure), service.id + ': network exposure').toBe(true)
      expect(service.dataAccess.length, service.id + ': data access').toBeGreaterThan(0)
      expect(service.reviewNotes.length, service.id + ': review notes').toBeGreaterThan(0)
      expect(service.backupScope.length, service.id + ': backup scope').toBeGreaterThan(0)
      expect(service.restoreNotes.length, service.id + ': restore notes').toBeGreaterThan(0)
      expect(service.accessNotes.length, service.id + ': access notes').toBeGreaterThan(0)
      for (const key of service.accessConfigKeys) expect(answerKeys.has(key), service.id + ': ' + key).toBe(true)
      expect(service.backupTarget, service.id + ': backup target').toBe(
        service.kind === 'embedded' ? 'parent-guest' : service.kind === 'dynamic' ? 'dynamic-guest' : 'guest',
      )
      expect(service.execution).toBe('catalog-only')
    }
  })

  it('uses only service identifiers accepted by the job contract', () => {
    for (const service of hisServices) {
      expect(hisServiceIdSchema.safeParse(service.id).success).toBe(true)
    }
  })

  it('uses unique stable service identifiers', () => {
    const ids = hisServices.map((service) => service.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('references only keys present in the installer answers schema', () => {
    for (const service of hisServices) {
      if (service.configSource === 'runtime-registry') {
        expect(service.configKey, service.id).toBeUndefined()
        expect(service.kind, service.id).toBe('dynamic')
        continue
      }
      expect(service.configKey, service.id).toBeTruthy()
      expect(answerKeys.has(service.configKey!), service.id + ': ' + service.configKey).toBe(true)
    }
  })

  it('matches declared defaults to core/00-config.sh', () => {
    for (const service of hisServices) {
      if (!service.configKey) continue
      const actual = configuredDefault(service.configKey)
      expect(actual, service.id + ': missing default in core/00-config.sh').toBeDefined()
      const expected = service.defaultMode === 'prompt' ? '' : String(service.defaultMode)
      expect(actual, service.id + ': ' + service.configKey).toBe(expected)
    }
  })

  it('does not advertise a generic update operation', () => {
    for (const service of hisServices) {
      expect(service.operations).not.toContain('update')
    }
  })

  it('keeps ProxUI lifecycle capabilities limited to implemented actions', () => {
    const proxui = hisServices.find((service) => service.id === 'proxui')
    expect(proxui?.operations).toEqual(['status', 'reconfigure'])
  })

  it('keeps all services descriptive until execution is implemented', () => {
    expect(hisServices.every((service) => service.execution === 'catalog-only')).toBe(true)
  })
})
