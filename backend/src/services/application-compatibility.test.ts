import { describe, expect, it } from 'vitest'
import { evaluateApplicationCompatibility, type ApplicationCompatibilityInput } from './application-compatibility.js'

const input = (): ApplicationCompatibilityInput => ({
  requirements: {
    minProxmoxVersion: '8.2.0',
    maxProxmoxVersionExclusive: '9.0.0',
    architectures: ['amd64'],
    guestTypes: ['lxc', 'qemu'],
    requiredStorageTypes: ['zfspool'],
    requiredBridges: ['vmbr0'],
  },
  environment: {
    proxmoxVersion: '8.4.1',
    architecture: 'amd64',
    guestType: 'lxc',
    availableStorageTypes: ['zfspool', 'dir'],
    availableBridges: ['vmbr0', 'vmbr1'],
  },
})

describe('application compatibility evaluator', () => {
  it('reports compatible only when all declared requirements are satisfied', () => {
    const result = evaluateApplicationCompatibility(input())
    expect(result.status).toBe('compatible')
    expect(result.executionAvailable).toBe(false)
    expect(result.checks.every((check) => check.state === 'compatible')).toBe(true)
  })

  it('rejects versions below minimum and at the exclusive maximum', () => {
    const value = input()
    value.environment.proxmoxVersion = '8.1.9'
    expect(evaluateApplicationCompatibility(value).status).toBe('incompatible')
    value.environment.proxmoxVersion = '9.0.0'
    expect(evaluateApplicationCompatibility(value).status).toBe('incompatible')
  })

  it('reports architecture, guest, storage and bridge mismatches', () => {
    const value = input()
    value.environment.architecture = 'arm64'
    value.environment.guestType = 'qemu'
    value.environment.availableStorageTypes = ['dir']
    value.environment.availableBridges = ['vmbr1']
    const result = evaluateApplicationCompatibility(value)
    expect(result.status).toBe('incompatible')
    expect(result.checks.filter((check) => check.state === 'incompatible').map((check) => check.code))
      .toEqual(['architecture', 'storage-types', 'network-bridges'])
  })

  it('preserves unknown when target inventory is incomplete', () => {
    const value = input()
    delete value.environment.proxmoxVersion
    delete value.environment.architecture
    delete value.environment.guestType
    delete value.environment.availableStorageTypes
    delete value.environment.availableBridges
    expect(evaluateApplicationCompatibility(value).status).toBe('unknown')
  })

  it('rejects unsafe integer version components instead of assuming compatibility', () => {
    const value = input()
    value.environment.proxmoxVersion = '8.999999999999999999999.1'
    expect(evaluateApplicationCompatibility(value).status).toBe('unsupported')
  })

  it('marks malformed version constraints unsupported instead of assuming compatibility', () => {
    const value = input()
    value.requirements.minProxmoxVersion = 'latest'
    expect(evaluateApplicationCompatibility(value).status).toBe('unsupported')
  })
})
