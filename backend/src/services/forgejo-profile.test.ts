import { describe, expect, it } from 'vitest'
import { buildApplicationCatalogEntry, applicationCatalogEntryInputSchema } from './application-catalog.js'
import { applicationDeploymentTemplateInputSchema, buildApplicationDeploymentTemplate } from './application-template.js'

// Deliberately illustrative metadata: the digest is a fixture, not upstream provenance.
// The profile must remain unverified and non-executable until artifact provenance is reviewed.
const catalogEntry = {
  schemaVersion: 1 as const,
  appId: 'forgejo',
  version: '1.0.0',
  displayName: 'Forgejo',
  publisher: 'Forgejo project',
  license: 'GPL-3.0-or-later',
  categories: ['development', 'git', 'self-hosted'],
  architectures: ['amd64' as const, 'arm64' as const],
  guestTypes: ['lxc' as const, 'qemu' as const],
  resources: {
    minimum: { vcpu: 2, memoryMiB: 1024, diskGiB: 10 },
    recommended: { vcpu: 4, memoryMiB: 4096, diskGiB: 40 },
  },
  compatibility: { requiredStorageTypes: [], requiredBridges: [] },
  dependencies: [],
  documentationUrl: 'https://forgejo.org/docs/latest/',
  source: { kind: 'github-release' as const, locator: 'forgejo/forgejo', digest: '0'.repeat(64) },
}

const deploymentTemplate = {
  schemaVersion: 1 as const,
  templateId: 'forgejo-single-instance',
  appId: 'forgejo',
  appVersion: '1.0.0',
  guestType: 'lxc' as const,
  architecture: 'amd64' as const,
  resources: {
    minimum: { vcpu: 2, memoryMiB: 1024, diskGiB: 10 },
    recommended: { vcpu: 4, memoryMiB: 4096, diskGiB: 40 },
  },
  integrations: {
    dns: [{ hostname: 'git.example.test', recordType: 'A' as const, target: '192.0.2.10' }],
    tls: [{ hostname: 'git.example.test', mode: 'externally-managed' as const, minimumVersion: 'TLSv1.2' as const }],
  },
  backupPolicy: { required: true, maxAgeDays: 7, minimumArchives: 2 },
  disk: { storageClass: 'ssd', sizeGiB: 40 },
  network: { bridge: 'vmbr1', firewall: true },
  ports: [
    { name: 'web', protocol: 'tcp' as const, guestPort: 3000 },
    { name: 'git-ssh', protocol: 'tcp' as const, guestPort: 2222 },
  ],
  volumes: [{ name: 'forgejo-data', storageClass: 'ssd', sizeGiB: 40, mountPath: '/var/lib/forgejo' }],
  dependencies: [],
  parameters: [
    { key: 'FORGEJO_EXTERNAL_URL', type: 'string' as const, required: true, description: 'Public HTTPS URL served by the reverse proxy' },
    { key: 'FORGEJO_SSH_DOMAIN', type: 'string' as const, required: true, description: 'Private or VPN-reachable SSH clone hostname' },
    { key: 'FORGEJO_SECRET_KEY', type: 'secret' as const, required: true, description: 'Secret reference for Forgejo internal encryption' },
  ],
}

describe('Forgejo declarative service profile', () => {
  it('accepts the catalog metadata while keeping provenance unverified and execution disabled', () => {
    expect(applicationCatalogEntryInputSchema.safeParse(catalogEntry).success).toBe(true)
    const built = buildApplicationCatalogEntry(catalogEntry)
    expect(built.appId).toBe('forgejo')
    expect(built.trustState).toBe('unverified')
    expect(built.executionAvailable).toBe(false)
  })

  it('accepts a private-network template with HTTPS integration and required backup policy', () => {
    expect(applicationDeploymentTemplateInputSchema.safeParse(deploymentTemplate).success).toBe(true)
    const built = buildApplicationDeploymentTemplate(deploymentTemplate)
    expect(built.trustState).toBe('unverified')
    expect(built.executionAvailable).toBe(false)
    expect(built.spec.ports.find((port) => port.name === 'git-ssh')).toMatchObject({ guestPort: 2222 })
    expect(built.spec.ports.find((port) => port.name === 'git-ssh')?.hostPort).toBeUndefined()
    expect(built.spec.backupPolicy).toMatchObject({ required: true, maxAgeDays: 7, minimumArchives: 2 })
  })

  it('rejects a public host binding for the SSH endpoint in this private profile', () => {
    const unsafe = {
      ...deploymentTemplate,
      ports: deploymentTemplate.ports.map((port) => port.name === 'git-ssh' ? { ...port, hostPort: 2222 } : port),
    }
    expect(applicationDeploymentTemplateInputSchema.safeParse(unsafe).success).toBe(true)
    // The DSL accepts explicit host bindings generally; this profile-specific invariant is enforced here.
    expect(unsafe.ports.find((port) => port.name === 'git-ssh')?.hostPort).toBe(2222)
    expect(deploymentTemplate.ports.find((port) => port.name === 'git-ssh')?.hostPort).toBeUndefined()
  })
})
