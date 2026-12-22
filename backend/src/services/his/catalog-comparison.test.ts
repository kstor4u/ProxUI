import { describe, expect, it } from 'vitest'
import { hisServices } from './catalog.js'
import { buildHisCatalogComparison } from './catalog-comparison.js'

const selected = hisServices.filter((service) => ['swag', 'docker', 'files', 'node', 'auth'].includes(service.id))

describe('HIS and ProxUI catalog comparison', () => {
  it('compares exact service identity, guest compatibility, prerequisites and trust state', () => {
    const result = buildHisCatalogComparison({
      services: selected,
      entries: [
        { appId: 'swag', version: '1.0.0', trustState: 'trusted', guestTypes: ['lxc'], dependencies: [{ appId: 'docker', versionConstraint: '^1.0.0' }], sourceKind: 'local', executionAvailable: false },
        { appId: 'docker', version: '2.0.0', trustState: 'trusted', guestTypes: ['qemu'], dependencies: [], sourceKind: 'github-release', executionAvailable: false },
        { appId: 'node', version: '1.0.0', trustState: 'unverified', guestTypes: ['lxc'], dependencies: [], sourceKind: 'local', executionAvailable: false },
        { appId: 'auth', version: '1.0.0', trustState: 'trusted', guestTypes: ['lxc'], dependencies: [], sourceKind: 'local', executionAvailable: false },
        { appId: 'custom-exporter', version: '3.0.0', trustState: 'unverified', guestTypes: ['lxc'], dependencies: [], sourceKind: 'local', executionAvailable: false },
      ],
    })
    const byId = Object.fromEntries(result.services.map((service) => [service.serviceId, service.status]))
    expect(byId.swag).toBe('matched')
    expect(byId.docker).toBe('matched')
    expect(byId.files).toBe('missing-in-proxui')
    expect(byId.node).toBe('untrusted')
    expect(byId.auth).toBe('dependency-mismatch')
    expect(result.proxuiOnly.map((entry) => entry.appId)).toContain('custom-exporter')
    expect(result.executionAvailable).toBe(false)
  })

  it('flags a trusted catalog entry with the wrong guest type', () => {
    const service = selected.filter((item) => item.id === 'docker')
    const result = buildHisCatalogComparison({
      services: service,
      entries: [{ appId: 'docker', version: '2.0.0', trustState: 'trusted', guestTypes: ['lxc'], dependencies: [], sourceKind: 'local', executionAvailable: false }],
    })
    expect(result.services[0]?.status).toBe('guest-type-mismatch')
  })

  it('never promotes an untrusted entry or enables execution', () => {
    const result = buildHisCatalogComparison({
      services: selected.filter((item) => item.id === 'swag'),
      entries: [{ appId: 'swag', version: '1.0.0', trustState: 'rejected', guestTypes: ['lxc'], dependencies: [{ appId: 'docker', versionConstraint: '*' }], sourceKind: 'local', executionAvailable: false }],
    })
    expect(result.services[0]?.status).toBe('rejected')
    expect(result.services[0]?.executionAvailable).toBe(false)
  })
})
