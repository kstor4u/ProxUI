import { describe, expect, it } from 'vitest'
import { hisServices } from './catalog.js'
import {
  buildHisDependencyPlan,
  HisDependencyError,
  hisDependencies,
  validateHisDependencies,
  type ServiceDependency,
} from './dependencies.js'

describe('HIS dependency registry', () => {
  it('references known catalogue services and carries evidence', () => {
    expect(() => validateHisDependencies()).not.toThrow()
    const ids = new Set(hisServices.map((service) => service.id))
    for (const edge of hisDependencies) {
      expect(ids.has(edge.from), edge.from).toBe(true)
      if (edge.to.startsWith('host:')) continue
      expect(ids.has(edge.to), edge.to).toBe(true)
      expect(edge.evidence.length).toBeGreaterThan(0)
    }
  })

  it('keeps embedded services attached to their parent guest', () => {
    const parentGuest: Record<string, number> = { crowdsec: 101, portal: 101, arr: 103 }
    for (const [id, guestId] of Object.entries(parentGuest)) {
      const service = hisServices.find((item) => item.id === id)
      expect(service?.kind).toBe('embedded')
      expect(service?.guestId).toBe(guestId)
    }
  })

  it('preserves the known default guest identifiers', () => {
    const expected: Record<string, number> = {
      swag: 101, docker: 103, files: 104, xmrig: 105, wireguard: 106,
      node: 107, mail: 108, dns: 109, monitor: 110, ai: 111,
      auth: 112, maps: 113, proxui: 114,
    }
    for (const [id, guestId] of Object.entries(expected)) {
      expect(hisServices.find((service) => service.id === id)?.guestId, id).toBe(guestId)
    }
  })

  it('rejects unknown endpoints, missing conditions, and dependency cycles', () => {
    const base: ServiceDependency = {
      from: 'swag', to: 'docker', kind: 'required',
      evidence: [{ file: 'test', detail: 'fixture' }],
    }
    expect(() => validateHisDependencies([{ ...base, to: 'not-a-service' }])).toThrow(HisDependencyError)
    expect(() => validateHisDependencies([{ ...base, kind: 'conditional' }])).toThrow(/Condition absente/)
    expect(() => validateHisDependencies([
      base,
      { ...base, from: 'docker', to: 'swag' },
    ])).toThrow(/Cycle required/)
  })

  it('adds required dependencies transitively without adding integrations', () => {
    const plan = buildHisDependencyPlan(['proxui', 'arr'])
    expect(plan.services).toContain('swag')
    expect(plan.services).toContain('docker')
    expect(plan.addedRequired).toEqual(expect.arrayContaining(['swag', 'docker']))
    expect(plan.deploymentOrder.indexOf('docker')).toBeLessThan(plan.deploymentOrder.indexOf('arr'))
    expect(plan.deploymentOrder.indexOf('swag')).toBeLessThan(plan.deploymentOrder.indexOf('proxui'))
    expect(plan.integrations).toContainEqual({ service: 'swag', requires: 'docker', kind: 'integration' })
  })

  it('activates Maps to Authelia only for an effective Authelia mode', () => {
    expect(buildHisDependencyPlan(['maps'], { mapsAuth: 'basic', authEnabled: true }).services).toEqual(['maps'])
    expect(buildHisDependencyPlan(['maps'], { mapsAuth: 'authelia' }).services).toEqual(['auth', 'maps'])
    expect(buildHisDependencyPlan(['maps'], { mapsAuth: 'auto', authEnabled: true }).services).toEqual(['auth', 'maps'])
    expect(buildHisDependencyPlan(['maps'], { mapsAuth: 'auto', authEnabled: false }).services).toEqual(['maps'])
  })

  it('activates WireGuard to DNS only when both options are enabled', () => {
    expect(buildHisDependencyPlan(['wireguard'], { dnsEnabled: true, dnsForWireguard: false }).services).toEqual(['wireguard'])
    expect(buildHisDependencyPlan(['wireguard'], { dnsEnabled: true, dnsForWireguard: true }).services).toEqual(['wireguard', 'dns'])
    expect(buildHisDependencyPlan(['dns', 'wireguard'], { dnsEnabled: true, dnsForWireguard: true }).services).toEqual(['wireguard', 'dns'])
  })

  it('does not make Mail depend on SWAG', () => {
    const plan = buildHisDependencyPlan(['mail'])
    expect(plan.services).toEqual(['mail'])
    expect(plan.addedRequired).toEqual([])
  })

  it('reports the certificate integration without making it mandatory', () => {
    const plan = buildHisDependencyPlan(['mail', 'swag'])
    expect(plan.integrations).toContainEqual({ service: 'mail', requires: 'swag', kind: 'integration' })
  })

  it('uses the installer deployment order for selected services', () => {
    const plan = buildHisDependencyPlan(['files', 'docker', 'swag'])
    expect(plan.deploymentOrder).toEqual(['files', 'docker', 'swag'])
  })


  it('rejects a cycle formed by active conditional dependencies', () => {
    const evidence = [{ file: 'test', detail: 'conditional cycle fixture' }]
    const conditionalCycle: ServiceDependency[] = [
      { from: 'swag', to: 'docker', kind: 'conditional', condition: 'maps-auth-authelia', evidence },
      { from: 'docker', to: 'swag', kind: 'conditional', condition: 'maps-auth-authelia', evidence },
    ]
    expect(() => buildHisDependencyPlan(
      ['swag'],
      { mapsAuth: 'authelia' },
      conditionalCycle,
    )).toThrow(/Cycle de dépendances actives/)
  })

  it('rejects unknown selected service identifiers', () => {
    expect(() => buildHisDependencyPlan(['not-a-service'])).toThrow(/Service sélectionné inconnu/)
  })
})
