import { describe, expect, it } from 'vitest'
import { buildApplicationDeploymentPreview, type ApplicationDeploymentPreviewInput } from './application-deployment-preview.js'
import type { ApplicationDependencyNode } from './application-dependencies.js'

const dependencyCatalog: ApplicationDependencyNode[] = [
  { appId: 'paperless', version: '2.14.7', dependencies: [{ appId: 'postgresql', versionConstraint: '^16.0.0' }] },
  { appId: 'postgresql', version: '16.2.0', dependencies: [] },
]

const input = (): ApplicationDeploymentPreviewInput => ({
  template: {
    templateId: 'paperless-default', appId: 'paperless', appVersion: '2.14.7', specDigest: 'a'.repeat(64),
    spec: {
      guestType: 'lxc', architecture: 'amd64',
      resources: { minimum: { vcpu: 2, memoryMiB: 2048, diskGiB: 20 }, recommended: { vcpu: 4, memoryMiB: 4096, diskGiB: 80 } },
      disk: { storageClass: 'ssd', sizeGiB: 80 },
      network: { bridge: 'vmbr0', vlanTag: 20, firewall: true },
      ports: [{ protocol: 'tcp', hostPort: 18000, guestPort: 8000 }],
      volumes: [{ storageClass: 'ssd', sizeGiB: 20, mountPath: '/srv/data' }],
      dependencies: [{ appId: 'postgresql', versionConstraint: '^16.0.0' }],
    },
  },
  catalog: {
    definitionDigest: 'b'.repeat(64), trustState: 'trusted',
    architectures: ['amd64'], guestTypes: ['lxc'],
    compatibility: { minProxmoxVersion: '8.2.0', maxProxmoxVersionExclusive: '9.0.0', requiredStorageTypes: ['ssd'], requiredBridges: ['vmbr0'] },
  },
  inventory: {
    snapshotDigest: 'c'.repeat(64), serverId: 'server-1', node: 'pve-1', proxmoxVersion: '8.4.1',
    architecture: 'amd64', availableVcpu: 8, availableMemoryMiB: 16384,
    storageClasses: [{ id: 'ssd', availableGiB: 200 }],
    bridges: [{ name: 'vmbr0', vlanAware: true }],
    existingGuestIds: [100, 101], usedHostPorts: ['tcp:443'],
  },
  target: { guestId: 204 },
  dependencyCatalog,
  backupPolicyStatus: 'compliant',
  now: new Date('2026-12-22T12:00:00.000Z'),
})

describe('application deployment preview', () => {
  it('creates a deterministic digest-bound preview when all preconditions are known', () => {
    const first = buildApplicationDeploymentPreview(input())
    const second = buildApplicationDeploymentPreview(input())
    expect(first.readyForReview).toBe(true)
    expect(first.executionAvailable).toBe(false)
    expect(first.planDigest).toBe(second.planDigest)
    expect(first.dependencyOrder).toEqual(['postgresql@16.2.0', 'paperless@2.14.7'])
    expect(first.dependencyGraph).toEqual({ nodes: first.dependencyOrder, edges: [{ from: 'paperless@2.14.7', to: 'postgresql@16.2.0' }], truncated: false })
    expect(first.expiresAt).toBe('2026-12-22T12:05:00.000Z')
  })

  it('blocks ID, resource, storage, bridge, port and backup policy conflicts', () => {
    const value = input()
    value.target.guestId = 100
    value.inventory.availableVcpu = 1
    value.inventory.availableMemoryMiB = 512
    value.inventory.storageClasses = [{ id: 'ssd', availableGiB: 10 }]
    value.inventory.bridges = [{ name: 'vmbr0', vlanAware: false }]
    value.inventory.usedHostPorts = ['tcp:18000']
    value.backupPolicyStatus = 'non_compliant'
    const result = buildApplicationDeploymentPreview(value)
    expect(result.readyForReview).toBe(false)
    expect(result.blockers).toEqual(['guest-id', 'cpu', 'memory', 'storage', 'network', 'ports', 'backup-policy'])
  })

  it('blocks duplicate host port mappings within one deployment preview', () => {
    const value = input()
    value.template.spec.ports.push({ protocol: 'tcp', hostPort: 18000, guestPort: 8080 })
    value.inventory.usedHostPorts = []
    const result = buildApplicationDeploymentPreview(value)
    expect(result.readyForReview).toBe(false)
    expect(result.blockers).toContain('ports')
    expect(result.checks.find((check) => check.code === 'ports')?.summary)
      .toContain('same host port more than once')
  })

  it('checks free capacity independently for every volume storage class', () => {
    const value = input()
    value.template.spec.volumes.push({ storageClass: 'archive', sizeGiB: 40, mountPath: '/srv/archive' })
    value.inventory.storageClasses = [{ id: 'ssd', availableGiB: 200 }, { id: 'archive', availableGiB: 20 }]
    const blocked = buildApplicationDeploymentPreview(value)
    expect(blocked.blockers).toContain('storage')
    expect(blocked.checks.find((check) => check.code === 'storage')?.state).toBe('blocked')

    value.inventory.storageClasses = [{ id: 'ssd', availableGiB: 200 }, { id: 'archive', availableGiB: 100 }]
    const passed = buildApplicationDeploymentPreview(value)
    expect(passed.checks.find((check) => check.code === 'storage')?.state).toBe('passed')
  })

  it('keeps missing inventory, untrusted catalog and absent dependency snapshot unknown', () => {
    const value = input()
    value.catalog.trustState = 'unverified'
    delete value.inventory.availableVcpu
    delete value.inventory.availableMemoryMiB
    delete value.inventory.storageClasses
    delete value.inventory.bridges
    delete value.inventory.existingGuestIds
    delete value.inventory.usedHostPorts
    delete value.dependencyCatalog
    value.backupPolicyStatus = 'unknown'
    const result = buildApplicationDeploymentPreview(value)
    expect(result.readyForReview).toBe(false)
    expect(result.unknowns).toContain('catalog-trust')
    expect(result.unknowns).toContain('cpu')
    expect(result.unknowns).toContain('dependencies')
  })

  it('binds catalog and backup policy digests into the plan fingerprint', () => {
    const value = input()
    value.backupPolicyDigest = 'd'.repeat(64)
    const first = buildApplicationDeploymentPreview(value)
    expect(first.catalogDigest).toBe('b'.repeat(64))
    expect(first.policyDigest).toBe('d'.repeat(64))
    value.backupPolicyDigest = 'e'.repeat(64)
    const second = buildApplicationDeploymentPreview(value)
    expect(second.planDigest).not.toBe(first.planDigest)
  })

  it('shows DNS and TLS requirements without provisioning them', () => {
    const value = input()
    value.template.spec.integrations = {
      dns: [{ hostname: 'paperless.example.com', recordType: 'A', target: '192.0.2.10' }],
      tls: [{ hostname: 'paperless.example.com', mode: 'externally-managed', minimumVersion: 'TLSv1.3' }],
    }
    const result = buildApplicationDeploymentPreview(value)
    expect(result.effects).toContain('DNS requirement: A paperless.example.com -> 192.0.2.10 (not provisioned).')
    expect(result.effects).toContain('TLS requirement: paperless.example.com via externally-managed with minimum TLSv1.3 (not provisioned).')
    expect(result.risks.some((risk) => risk.includes('authoritative zone'))).toBe(true)
    expect(result.risks.some((risk) => risk.includes('TLS evidence is a point-in-time read-only handshake'))).toBe(true)
    expect(result.executionAvailable).toBe(false)
  })

  it('accepts DNS requirements only when digest-bound recursive resolver evidence passes', () => {
    const value = input()
    value.template.spec.integrations = { dns: [{ hostname: 'paperless.example.com', recordType: 'A', target: '192.0.2.10' }], tls: [] }
    value.dnsEvidence = { state: 'passed', digest: 'f'.repeat(64), observedAt: '2026-12-22T12:00:00.000Z' }
    const passed = buildApplicationDeploymentPreview(value)
    expect(passed.checks.find((check) => check.code === 'dns-evidence')?.state).toBe('passed')
    expect(passed.unknowns).not.toContain('dns-evidence')
    expect(passed.integrationEvidenceDigest).toMatch(/^[a-f0-9]{64}$/)

    value.dnsEvidence = { state: 'blocked', digest: 'e'.repeat(64), observedAt: '2026-12-22T12:00:00.000Z' }
    const blocked = buildApplicationDeploymentPreview(value)
    expect(blocked.blockers).toContain('dns-evidence')
    expect(blocked.planDigest).not.toBe(passed.planDigest)
  })

  it('binds successful TLS evidence to the plan and blocks certificate or protocol failures', () => {
    const value = input()
    value.template.spec.integrations = { dns: [], tls: [{ hostname: 'paperless.example.com', mode: 'existing', minimumVersion: 'TLSv1.3' }] }
    value.tlsEvidence = { state: 'passed', digest: 'f'.repeat(64), observedAt: '2026-12-22T12:00:00.000Z', records: [] }
    const passed = buildApplicationDeploymentPreview(value)
    expect(passed.checks.find((check) => check.code === 'tls-evidence')?.state).toBe('passed')
    expect(passed.unknowns).not.toContain('tls-evidence')
    value.tlsEvidence = { state: 'blocked', digest: 'e'.repeat(64), observedAt: '2026-12-22T12:00:00.000Z', records: [] }
    const blocked = buildApplicationDeploymentPreview(value)
    expect(blocked.blockers).toContain('tls-evidence')
    expect(blocked.planDigest).not.toBe(passed.planDigest)
  })

  it('does not mark declared DNS or TLS integrations ready without collected evidence', () => {
    const value = input()
    value.template.spec.integrations = {
      dns: [{ hostname: 'paperless.example.com', recordType: 'A', target: '192.0.2.10' }],
      tls: [{ hostname: 'paperless.example.com', mode: 'externally-managed', minimumVersion: 'TLSv1.3' }],
    }
    const result = buildApplicationDeploymentPreview(value)
    expect(result.readyForReview).toBe(false)
    expect(result.unknowns).toContain('dns-evidence')
    expect(result.unknowns).toContain('tls-evidence')
    expect(result.checks.find((check) => check.code === 'dns-evidence')?.state).toBe('unknown')
    expect(result.checks.find((check) => check.code === 'tls-evidence')?.state).toBe('unknown')
  })

  it('documents exact proposed effects, unsupported integrations and safe rollback boundaries', () => {
    const result = buildApplicationDeploymentPreview(input())
    expect(result.effects).toContain('Create exactly one lxc guest with ID 204 on server-1/pve-1.')
    expect(result.effects).toContain('Allocate 20 GiB on ssd and mount it at /srv/data.')
    expect(result.effects).toContain('Declare TCP guest port 8000 mapped to host port 18000; no port is reserved.')
    expect(result.risks.some((risk) => risk.includes('DNS evidence is a point-in-time recursive-resolver lookup'))).toBe(true)
    expect(result.risks.some((risk) => risk.includes('TLS evidence is a point-in-time read-only handshake'))).toBe(true)
    expect(result.risks.some((risk) => risk.includes('quota'))).toBe(true)
    expect(result.rollback.some((step) => step.includes('ambiguous effect'))).toBe(true)
    expect(result.rollback.some((step) => step.includes('Never delete persistent data volumes'))).toBe(true)
  })

  it('binds selected minimal, recommended and custom resources to the preview and digest', () => {
    const minimal = buildApplicationDeploymentPreview(input())
    expect(minimal.desired.resourceProfile).toBe('minimal')
    expect(minimal.desired.allocatedResources).toEqual({ vcpu: 2, memoryMiB: 2048, diskGiB: 80 })
    expect(minimal.desired.disk.sizeGiB).toBe(80)

    const recommendedInput = input()
    recommendedInput.resourceProfile = 'recommended'
    const recommended = buildApplicationDeploymentPreview(recommendedInput)
    expect(recommended.desired.allocatedResources).toEqual({ vcpu: 4, memoryMiB: 4096, diskGiB: 80 })
    expect(recommended.planDigest).not.toBe(minimal.planDigest)

    const customInput = input()
    customInput.resourceProfile = 'custom'
    customInput.customResources = { vcpu: 6, memoryMiB: 8192, diskGiB: 120 }
    const custom = buildApplicationDeploymentPreview(customInput)
    expect(custom.desired.allocatedResources).toEqual({ vcpu: 6, memoryMiB: 8192, diskGiB: 120 })
    expect(custom.desired.disk.sizeGiB).toBe(120)
    expect(custom.planDigest).not.toBe(recommended.planDigest)
  })

  it('checks storage capacity against the selected disk allocation', () => {
    const value = input()
    value.resourceProfile = 'recommended'
    value.inventory.storageClasses = [{ id: 'ssd', availableGiB: 90 }]
    const result = buildApplicationDeploymentPreview(value)
    expect(result.blockers).toContain('storage')
    expect(result.checks.find((check) => check.code === 'storage')?.state).toBe('blocked')
  })

  it('checks selected resource capacity and rejects custom resources below declared minima', () => {
    const value = input()
    value.resourceProfile = 'recommended'
    value.inventory.availableVcpu = 2
    value.inventory.availableMemoryMiB = 2048
    const result = buildApplicationDeploymentPreview(value)
    expect(result.blockers).toContain('cpu')
    expect(result.blockers).toContain('memory')

    const invalid = input()
    invalid.resourceProfile = 'custom'
    invalid.customResources = { vcpu: 1, memoryMiB: 4096, diskGiB: 80 }
    expect(() => buildApplicationDeploymentPreview(invalid)).toThrow('Custom resource allocation is below the declared minimum')
    const undersizedDisk = input()
    undersizedDisk.resourceProfile = 'custom'
    undersizedDisk.customResources = { vcpu: 4, memoryMiB: 4096, diskGiB: 40 }
    expect(() => buildApplicationDeploymentPreview(undersizedDisk)).toThrow('Custom disk allocation is below the template disk size')
  })

  it('rejects malformed backup policy digests', () => {
    const value = input()
    value.backupPolicyDigest = 'not-a-digest'
    expect(() => buildApplicationDeploymentPreview(value)).toThrow('Invalid deployment preview policy digest')
  })

  it('invalidates the digest when the inventory snapshot changes', () => {
    const first = buildApplicationDeploymentPreview(input())
    const changed = input()
    changed.inventory.snapshotDigest = 'd'.repeat(64)
    const second = buildApplicationDeploymentPreview(changed)
    expect(first.planDigest).not.toBe(second.planDigest)
  })
})
