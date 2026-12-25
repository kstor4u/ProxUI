import { describe, expect, it } from 'vitest'
import { buildApplicationAdapterDeclaration, buildHisPlanOnlyAdapterDescriptor } from './application-adapter-contract.js'

const manifest = () => ({
  schemaVersion: 1,
  adapterId: 'his-local',
  version: '1.0.0',
  provider: 'his',
  mode: 'plan-only',
  capabilities: ['plan', 'status', 'inspect', 'prepare', 'verify'],
  target: { serverId: 'server-1', guestType: 'lxc', guestId: 114 },
})

describe('versioned application adapter capability declaration', () => {
  it('records apply and rollback as deferred declarations, never available actions', () => {
    const declaration = buildApplicationAdapterDeclaration({
      ...manifest(), mode: 'declarative', capabilities: ['rollback', 'status', 'apply', 'inspect', 'plan', 'verify'],
    })
    expect(declaration.declaredCapabilities).toEqual(['apply', 'inspect', 'plan', 'rollback', 'status', 'verify'])
    expect(declaration.availableCapabilities).toEqual(['inspect', 'plan', 'status', 'verify'])
    expect(declaration.deferredCapabilities).toEqual(['apply', 'rollback'])
    expect(declaration.executionAvailable).toBe(false)
    expect(declaration.mutatingCapabilities).toEqual([])
    expect(declaration.safety).toEqual({
      shellAccess: false, remoteCommandExecution: false, secretMaterialAccess: false,
      mutationDispatchAvailable: false, requiresHumanApprovalForFutureMutation: true,
    })
  })

  it('rejects mutating declarations from the HIS plan-only descriptor', () => {
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), mode: 'declarative', capabilities: ['status', 'apply'],
    })).toThrow()
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), mode: 'plan-only', capabilities: ['status', 'plan', 'rollback'],
    })).toThrow()
  })
})

describe('HIS plan-only adapter contract', () => {
  it('normalizes a target-bound, non-mutating capability declaration', () => {
    const result = buildHisPlanOnlyAdapterDescriptor(manifest())
    expect(result.capabilities).toEqual(['inspect', 'plan', 'prepare', 'status', 'verify'])
    expect(result.readOnlyCapabilities).toEqual(['inspect', 'plan', 'prepare', 'status', 'verify'])
    expect(result.executionAvailable).toBe(false)
    expect(result.mutatingCapabilities).toEqual([])
    expect(result.safety).toEqual({
      shellAccess: false,
      remoteCommandExecution: false,
      secretMaterialAccess: false,
      prepareMutatesTarget: false,
      verifyMutatesTarget: false,
      requiresHumanApprovalForFutureMutation: true,
    })
  })

  it('binds a deterministic digest to the normalized, versioned manifest', () => {
    const first = buildHisPlanOnlyAdapterDescriptor(manifest())
    const second = buildHisPlanOnlyAdapterDescriptor({ ...manifest(), capabilities: [...manifest().capabilities].reverse() })
    expect(first.protocolVersion).toBe(2)
    expect(first.manifestDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(second.manifestDigest).toBe(first.manifestDigest)
  })

  it('supports a status-only adapter without implying plan or mutation', () => {
    const result = buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), mode: 'status-only', capabilities: ['status'],
    })
    expect(result.capabilities).toEqual(['status'])
    expect(result.readOnlyCapabilities).toEqual(['status'])
    expect(result.executionAvailable).toBe(false)
  })

  it('preserves fail-closed invariants across every generated read-only capability subset', () => {
    const allowed = ['status', 'inspect', 'plan', 'prepare', 'verify'] as const
    for (let mask = 0; mask < 1 << allowed.length; mask += 1) {
      const capabilities = allowed.filter((_, index) => (mask & (1 << index)) !== 0)
      const input = { ...manifest(), capabilities }
      if (!capabilities.includes('status') || !capabilities.includes('plan')) {
        expect(() => buildHisPlanOnlyAdapterDescriptor(input), `mask ${mask}`).toThrow()
        continue
      }
      const descriptor = buildHisPlanOnlyAdapterDescriptor(input)
      expect(descriptor.capabilities, `capabilities at mask ${mask}`).toEqual([...capabilities].sort())
      expect(descriptor.readOnlyCapabilities).toEqual([...capabilities].sort())
      expect(descriptor.executionAvailable).toBe(false)
      expect(descriptor.mutatingCapabilities).toEqual([])
      expect(descriptor.safety.prepareMutatesTarget).toBe(false)
      expect(descriptor.safety.verifyMutatesTarget).toBe(false)
    }
  })

  it('rejects mutating or arbitrary capabilities and unknown command fields', () => {
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), capabilities: ['status', 'apply'],
    })).toThrow()
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), capabilities: ['status', 'rollback'],
    })).toThrow()
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), command: 'anything',
    })).toThrow()
  })

  it('rejects duplicate capabilities, missing status and unbound targets', () => {
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), capabilities: ['status', 'status'],
    })).toThrow()
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), capabilities: ['plan'],
    })).toThrow()
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), target: { serverId: 'server-1', guestType: 'lxc', guestId: 99 },
    })).toThrow()
  })

  it('requires plan capability before prepare or verify can be declared', () => {
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), capabilities: ['status', 'prepare', 'verify'],
    })).toThrow()
  })

  it('rejects status-only manifests that claim planning capability', () => {
    expect(() => buildHisPlanOnlyAdapterDescriptor({
      ...manifest(), mode: 'status-only',
    })).toThrow()
  })
})
