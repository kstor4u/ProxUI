import { createHash } from 'node:crypto'
import { evaluateApplicationCompatibility } from './application-compatibility.js'
import { resolveApplicationDependencies, type ApplicationDependencyNode } from './application-dependencies.js'
import { buildApplicationDependencyGraph } from './application-dependency-graph.js'
import { resolveApplicationResourceProfile, type ApplicationResourceProfile, type ApplicationResourceAllocation } from './application-resource-profiles.js'

type CheckState = 'passed' | 'blocked' | 'unknown'
type PreviewCheck = { code: string; state: CheckState; summary: string }

export type ApplicationDeploymentPreviewInput = {
  template: {
    templateId: string
    appId: string
    appVersion: string
    specDigest: string
    spec: {
      guestType: 'qemu' | 'lxc'
      architecture: 'amd64' | 'arm64'
      resources: { minimum: { vcpu: number; memoryMiB: number; diskGiB: number }; recommended: { vcpu: number; memoryMiB: number; diskGiB: number } }
      disk: { storageClass: string; sizeGiB: number }
      network: { bridge: string; vlanTag?: number; firewall: boolean }
      ports: Array<{ protocol: 'tcp' | 'udp'; hostPort?: number; guestPort: number }>
      volumes: Array<{ storageClass: string; sizeGiB: number; mountPath: string }>
      dependencies: Array<{ appId: string; versionConstraint: string }>
      backupPolicy?: { required: boolean; maxAgeDays?: number; minimumArchives?: number }
      integrations?: {
        dns: Array<{ hostname: string; recordType: 'A' | 'AAAA' | 'CNAME'; target: string }>
        tls: Array<{ hostname: string; mode: 'existing' | 'externally-managed'; minimumVersion?: 'TLSv1.2' | 'TLSv1.3' }>
      }
    }
  }
  catalog: {
    definitionDigest: string
    trustState: 'unverified' | 'trusted' | 'rejected'
    architectures: string[]
    guestTypes: string[]
    compatibility: {
      minProxmoxVersion?: string
      maxProxmoxVersionExclusive?: string
      requiredStorageTypes?: string[]
      requiredBridges?: string[]
    }
  }
  inventory: {
    snapshotDigest: string
    serverId: string
    node: string
    proxmoxVersion?: string
    architecture?: string
    availableVcpu?: number
    availableMemoryMiB?: number
    storageClasses?: Array<{ id: string; type?: string; availableGiB: number }>
    bridges?: Array<{ name: string; vlanAware?: boolean }>
    existingGuestIds?: number[]
    usedHostPorts?: string[]
  }
  target: { guestId: number }
  dependencyCatalog?: ApplicationDependencyNode[]
  resourceProfile?: ApplicationResourceProfile
  customResources?: unknown
  backupPolicyStatus?: 'compliant' | 'not_required' | 'non_compliant' | 'unknown'
  backupPolicyDigest?: string
  parameterDigest?: string
  dnsEvidence?: { state: 'passed' | 'blocked' | 'unknown'; digest: string; observedAt: string }
  tlsEvidence?: { state: 'passed' | 'blocked' | 'unknown'; digest: string; observedAt: string; records: Array<{ hostname: string; state: 'passed' | 'blocked' | 'unknown'; observedAt: string; address: string | null; protocol: string | null; validTo: string | null; fingerprint256: string | null; reason: string }> }
  now?: Date
}

function addCompatibilityChecks(checks: PreviewCheck[], status: 'compatible' | 'incompatible' | 'unknown' | 'unsupported') {
  checks.push({
    code: 'compatibility',
    state: status === 'compatible' ? 'passed' : status === 'unknown' ? 'unknown' : 'blocked',
    summary: status === 'compatible' ? 'Catalog compatibility requirements are satisfied.'
      : status === 'unknown' ? 'Compatibility cannot be confirmed from the available inventory.'
        : 'Catalog compatibility requirements are not satisfied or unsupported.',
  })
}

/** Create a deterministic deployment preview. It never schedules a job or invokes a Proxmox API. */
export function buildApplicationDeploymentPreview(input: ApplicationDeploymentPreviewInput) {
  const { template, catalog, inventory, target } = input
  const spec = template.spec
  const selectedProfile = resolveApplicationResourceProfile(spec.resources, input.resourceProfile ?? 'minimal', input.customResources)
  if (selectedProfile.profile === 'custom' && selectedProfile.resources.diskGiB < spec.disk.sizeGiB) {
    throw new Error('Custom disk allocation is below the template disk size')
  }
  const allocation = {
    ...selectedProfile.resources,
    // The template's declared disk size is an independent lower bound, even for the minimal profile.
    diskGiB: Math.max(selectedProfile.resources.diskGiB, spec.disk.sizeGiB),
  }
  if (![template.specDigest, catalog.definitionDigest, inventory.snapshotDigest].every((value) => /^[a-f0-9]{64}$/.test(value))) {
    throw new Error('Invalid deployment preview digest')
  }
  if (!inventory.serverId || !inventory.node) throw new Error('Invalid deployment preview target')

  const checks: PreviewCheck[] = []

  checks.push({
    code: 'catalog-trust',
    state: catalog.trustState === 'trusted' ? 'passed' : catalog.trustState === 'rejected' ? 'blocked' : 'unknown',
    summary: catalog.trustState === 'trusted' ? 'Catalog definition is trusted.'
      : catalog.trustState === 'rejected' ? 'Catalog definition has been rejected.'
        : 'Catalog definition has not been verified.',
  })

  const compatibility = evaluateApplicationCompatibility({
    requirements: {
      ...catalog.compatibility,
      architectures: catalog.architectures,
      guestTypes: catalog.guestTypes,
    },
    environment: {
      proxmoxVersion: inventory.proxmoxVersion,
      architecture: inventory.architecture,
      guestType: spec.guestType,
      availableStorageTypes: inventory.storageClasses?.map((item) => item.type ?? item.id),
      availableBridges: inventory.bridges?.map((item) => item.name),
    },
  })
  addCompatibilityChecks(checks, compatibility.status)

  checks.push({
    code: 'guest-id',
    state: !Number.isSafeInteger(target.guestId) || target.guestId < 100
      ? 'blocked'
      : inventory.existingGuestIds === undefined ? 'unknown'
        : inventory.existingGuestIds.includes(target.guestId) ? 'blocked' : 'passed',
    summary: !Number.isSafeInteger(target.guestId) || target.guestId < 100 ? 'Target guest ID is invalid.'
      : inventory.existingGuestIds === undefined ? 'Existing guest IDs are unknown.'
        : inventory.existingGuestIds.includes(target.guestId) ? 'Target guest ID already exists.'
          : 'Target guest ID is available.',
  })

  checks.push({
    code: 'cpu',
    state: inventory.availableVcpu === undefined ? 'unknown'
      : inventory.availableVcpu >= allocation.vcpu ? 'passed' : 'blocked',
    summary: inventory.availableVcpu === undefined ? 'Available CPU capacity is unknown.'
      : inventory.availableVcpu >= allocation.vcpu ? 'Available CPU capacity satisfies the selected profile.'
        : 'Available CPU capacity is below the selected profile allocation.',
  })
  checks.push({
    code: 'memory',
    state: inventory.availableMemoryMiB === undefined ? 'unknown'
      : inventory.availableMemoryMiB >= allocation.memoryMiB ? 'passed' : 'blocked',
    summary: inventory.availableMemoryMiB === undefined ? 'Available memory capacity is unknown.'
      : inventory.availableMemoryMiB >= allocation.memoryMiB ? 'Available memory satisfies the selected profile.'
        : 'Available memory is below the selected profile allocation.',
  })

  const requiredStorage = new Map<string, number>([[spec.disk.storageClass, allocation.diskGiB]])
  for (const volume of spec.volumes) {
    requiredStorage.set(volume.storageClass, (requiredStorage.get(volume.storageClass) ?? 0) + volume.sizeGiB)
  }
  const storageChecks = [...requiredStorage.entries()].map(([storageClass, requiredGiB]) => {
    const storage = inventory.storageClasses?.find((item) => item.id === storageClass)
    return {
      storageClass,
      requiredGiB,
      state: inventory.storageClasses === undefined ? 'unknown' as const
        : !storage || storage.availableGiB < requiredGiB ? 'blocked' as const : 'passed' as const,
    }
  })
  const failedStorage = storageChecks.filter((item) => item.state === 'blocked')
  const unknownStorage = storageChecks.filter((item) => item.state === 'unknown')
  checks.push({
    code: 'storage',
    state: failedStorage.length ? 'blocked' : unknownStorage.length ? 'unknown' : 'passed',
    summary: failedStorage.length
      ? 'One or more required storage classes are unavailable or lack sufficient free capacity.'
      : unknownStorage.length ? 'Capacity for one or more required storage classes is unknown.'
        : 'Known free storage capacity satisfies each disk and volume allocation.',
  })

  const bridge = inventory.bridges?.find((item) => item.name === spec.network.bridge)
  checks.push({
    code: 'network',
    state: inventory.bridges === undefined ? 'unknown'
      : !bridge ? 'blocked'
        : spec.network.vlanTag !== undefined && bridge.vlanAware === undefined ? 'unknown'
          : spec.network.vlanTag !== undefined && bridge.vlanAware === false ? 'blocked' : 'passed',
    summary: inventory.bridges === undefined ? 'Target bridge inventory is unknown.'
      : !bridge ? 'Required network bridge is unavailable.'
        : spec.network.vlanTag !== undefined && bridge.vlanAware === undefined ? 'VLAN awareness of the target bridge is unknown.'
          : spec.network.vlanTag !== undefined && bridge.vlanAware === false ? 'Target bridge is not VLAN-aware.'
            : 'Required network bridge and declared VLAN are supported by inventory.',
  })

  const hostPorts = spec.ports.filter((port) => port.hostPort !== undefined)
  const requestedHostPortKeys = hostPorts.map((port) => port.protocol + ':' + port.hostPort)
  const hasInternalHostPortCollision = new Set(requestedHostPortKeys).size !== requestedHostPortKeys.length
  const hasInventoryHostPortCollision = inventory.usedHostPorts !== undefined
    && requestedHostPortKeys.some((key) => inventory.usedHostPorts!.includes(key))
  checks.push({
    code: 'ports',
    state: hasInternalHostPortCollision || hasInventoryHostPortCollision ? 'blocked'
      : !hostPorts.length ? 'passed'
        : inventory.usedHostPorts === undefined ? 'unknown' : 'passed',
    summary: hasInternalHostPortCollision ? 'The deployment requests the same host port more than once for the same protocol.'
      : hasInventoryHostPortCollision ? 'One or more requested host ports are already in use.'
        : !hostPorts.length ? 'No host port mappings are requested.'
          : inventory.usedHostPorts === undefined ? 'Host port usage inventory is unknown.'
            : 'Requested host ports are available in the recorded inventory.',
  })

  const dependencyCatalog = input.dependencyCatalog?.map((entry) =>
    entry.appId === template.appId && entry.version === template.appVersion
      ? { ...entry, dependencies: spec.dependencies }
      : entry,
  )
  const dependencies = dependencyCatalog
    ? resolveApplicationDependencies({ catalog: dependencyCatalog, root: { appId: template.appId, version: template.appVersion } })
    : undefined
  const dependencyGraph = dependencies?.status === 'resolved' && dependencyCatalog
    ? buildApplicationDependencyGraph(dependencies, dependencyCatalog)
    : { nodes: [], edges: [], truncated: false }
  checks.push({
    code: 'dependencies',
    state: !dependencies ? 'unknown' : dependencies.status === 'resolved' ? 'passed' : 'blocked',
    summary: !dependencies ? 'Dependency catalog snapshot is unavailable.'
      : dependencies.status === 'resolved' ? 'Application dependencies resolve to a deterministic order.'
        : 'Application dependencies are missing, conflicting, cyclic or unsupported.',
  })

  const backupPolicy = input.backupPolicyStatus ?? (spec.backupPolicy?.required === false ? 'not_required' : 'unknown')
  if (input.backupPolicyDigest !== undefined && !/^[a-f0-9]{64}$/.test(input.backupPolicyDigest)) {
    throw new Error('Invalid deployment preview policy digest')
  }
  const policyDigest = input.backupPolicyDigest ?? createHash('sha256').update(JSON.stringify({ backupPolicy }), 'utf8').digest('hex')
  const parameterDigest = input.parameterDigest ?? createHash('sha256').update('{}', 'utf8').digest('hex')
  if (!/^[a-f0-9]{64}$/.test(parameterDigest)) throw new Error('Invalid deployment preview parameter digest')
  checks.push({
    code: 'backup-policy',
    state: backupPolicy === 'compliant' || backupPolicy === 'not_required' ? 'passed'
      : backupPolicy === 'non_compliant' ? 'blocked' : 'unknown',
    summary: backupPolicy === 'compliant' ? 'Required backup policy is satisfied.'
      : backupPolicy === 'not_required' ? 'No backup policy is required for this application.'
        : backupPolicy === 'non_compliant' ? 'Required backup policy is not satisfied.'
          : 'Backup policy compliance is unknown.',
  })

  const dnsRequirements = spec.integrations?.dns ?? []
  const dnsEvidenceState = dnsRequirements.length === 0 ? 'passed' : input.dnsEvidence?.state ?? 'unknown'
  if (input.dnsEvidence && !/^[a-f0-9]{64}$/.test(input.dnsEvidence.digest)) throw new Error('Invalid DNS evidence digest')
  checks.push({
    code: 'dns-evidence',
    state: dnsEvidenceState,
    summary: dnsRequirements.length === 0 ? 'No DNS integration evidence is required.'
      : dnsEvidenceState === 'passed' ? 'All declared DNS records match the configured recursive DNS resolver answers.'
        : dnsEvidenceState === 'blocked' ? 'One or more declared DNS records do not match configured recursive DNS resolver answers.'
          : 'DNS requirements are declared but configured recursive DNS resolver evidence is unavailable.',
  })
  const tlsRequirements = spec.integrations?.tls ?? []
  const tlsEvidenceState = tlsRequirements.length === 0 ? 'passed' : input.tlsEvidence?.state ?? 'unknown'
  if (input.tlsEvidence && !/^[a-f0-9]{64}$/.test(input.tlsEvidence.digest)) throw new Error('Invalid TLS evidence digest')
  checks.push({
    code: 'tls-evidence',
    state: tlsEvidenceState,
    summary: tlsRequirements.length === 0 ? 'No TLS integration evidence is required.'
      : tlsEvidenceState === 'passed' ? 'All sampled public TLS endpoints have a trusted, hostname-matched certificate and meet the minimum protocol.'
        : tlsEvidenceState === 'blocked' ? 'One or more TLS endpoints resolve to a non-public address, have an invalid certificate or do not meet the minimum protocol.'
          : 'TLS requirements are declared but read-only certificate evidence is unavailable.',
  })

  const blockers = checks.filter((check) => check.state === 'blocked').map((check) => check.code)
  const unknowns = checks.filter((check) => check.state === 'unknown').map((check) => check.code)
  const digestInput = {
    templateDigest: template.specDigest,
    catalogDigest: catalog.definitionDigest,
    inventoryDigest: inventory.snapshotDigest,
    policyDigest,
    parameterDigest,
    dnsEvidenceDigest: input.dnsEvidence?.digest ?? createHash('sha256').update('dns-evidence:not-collected', 'utf8').digest('hex'),
    tlsEvidenceDigest: input.tlsEvidence?.digest ?? createHash('sha256').update('tls-evidence:not-collected', 'utf8').digest('hex'),
    resourceProfile: selectedProfile.profile,
    allocatedResources: allocation,
    target: { serverId: inventory.serverId, node: inventory.node, guestId: target.guestId },
    backupPolicy,
    dependencyResolution: dependencies ?? null,
    dependencyGraph,
  }
  const planDigest = createHash('sha256').update(JSON.stringify(digestInput), 'utf8').digest('hex')
  const now = input.now ?? new Date()
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid deployment preview timestamp')
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000)
  return {
    schemaVersion: 1 as const,
    template: { templateId: template.templateId, appId: template.appId, version: template.appVersion, digest: template.specDigest },
    target: { serverId: inventory.serverId, node: inventory.node, guestType: spec.guestType, guestId: target.guestId },
    desired: {
      guestType: spec.guestType,
      architecture: spec.architecture,
      resources: spec.resources,
      resourceProfile: selectedProfile.profile,
      allocatedResources: allocation,
      disk: { ...spec.disk, sizeGiB: allocation.diskGiB },
      network: spec.network,
      ports: spec.ports,
      volumes: spec.volumes,
      backupPolicy: spec.backupPolicy ?? null,
    },
    observed: {
      proxmoxVersion: inventory.proxmoxVersion ?? null,
      architecture: inventory.architecture ?? null,
      availableVcpu: inventory.availableVcpu ?? null,
      availableMemoryMiB: inventory.availableMemoryMiB ?? null,
      storageClasses: inventory.storageClasses?.slice(0, 20) ?? null,
      bridges: inventory.bridges?.slice(0, 50) ?? null,
      guestIdAvailable: inventory.existingGuestIds === undefined ? null : !inventory.existingGuestIds.includes(target.guestId),
      backupPolicyStatus: backupPolicy,
    },
    inventoryDigest: inventory.snapshotDigest,
    catalogDigest: catalog.definitionDigest,
    policyDigest,
    parameterDigest,
    integrationEvidenceDigest: createHash('sha256').update(JSON.stringify({ dns: input.dnsEvidence?.digest ?? null, tls: input.tlsEvidence?.digest ?? null, tlsState: tlsEvidenceState }), 'utf8').digest('hex'),
    integrationEvidence: {
      dns: input.dnsEvidence ?? null,
      tls: input.tlsEvidence ?? { state: tlsRequirements.length === 0 ? 'passed' as const : 'unknown' as const, observedAt: now.toISOString(), digest: null, records: [] },
    },
    planDigest,
    generatedAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
    checks,
    blockers,
    unknowns,
    readyForReview: blockers.length === 0 && unknowns.length === 0,
    dependencyOrder: dependencies?.status === 'resolved' ? dependencies.order : [],
    dependencyGraph,
    effects: [
      'Create exactly one ' + spec.guestType + ' guest with ID ' + target.guestId + ' on ' + inventory.serverId + '/' + inventory.node + '.',
      'Assign ' + allocation.vcpu + ' vCPU and ' + allocation.memoryMiB + ' MiB memory using the ' + selectedProfile.profile + ' resource profile.',
      'Allocate ' + allocation.diskGiB + ' GiB on storage class ' + spec.disk.storageClass + '.',
      ...spec.volumes.map((volume) => 'Allocate ' + volume.sizeGiB + ' GiB on ' + volume.storageClass + ' and mount it at ' + volume.mountPath + '.'),
      'Attach bridge ' + spec.network.bridge + (spec.network.vlanTag === undefined ? '' : ' with VLAN ' + spec.network.vlanTag) + (spec.network.firewall ? ' and enable the guest firewall.' : ' without enabling the guest firewall.'),
      ...spec.ports.map((port) => 'Declare ' + port.protocol.toUpperCase() + ' guest port ' + port.guestPort + (port.hostPort === undefined ? ' without a host mapping.' : ' mapped to host port ' + port.hostPort + '; no port is reserved.')),
      ...(dependencies?.status === 'resolved' ? dependencies.order.map((item) => 'Resolve application dependency ' + item + ' before the root application.') : ['Dependency installation order is not executable in this preview.']),
      ...(spec.integrations?.dns ?? []).map((record) => 'DNS requirement: ' + record.recordType + ' ' + record.hostname + ' -> ' + record.target + ' (not provisioned).'),
      ...(spec.integrations?.tls ?? []).map((certificate) => 'TLS requirement: ' + certificate.hostname + ' via ' + certificate.mode + (certificate.minimumVersion ? ' with minimum ' + certificate.minimumVersion : '') + ' (not provisioned).'),
    ],
    risks: [
      'This preview reserves no guest ID, CPU, memory, storage, bridge, VLAN or host port; every observation can change before approval.',
      'The preview checks raw observed capacity only; no external resource quota or tenant quota is enforced.',
      'DNS evidence is a point-in-time recursive-resolver lookup; authoritative zone ownership, propagation completeness and TTL expiry are not guaranteed.',
      'TLS evidence is a point-in-time read-only handshake against one deterministic public IP per hostname; multi-address endpoints may differ and must be rechecked before any future apply.',
      'Persistent data volumes may outlive the guest and must not be deleted as an implicit rollback side effect.',
      'Catalog metadata, signatures, dependency versions, backup evidence and inventory snapshots must remain trusted and fresh until approval.',
    ],
    rollback: [
      'No change has been applied by this preview; there is nothing to roll back now.',
      'Before any future apply, create and verify a backup for the exact target and every persistent data volume covered by the change.',
      'If guest creation or a postcondition is ambiguous, stop, retain the target lock and require signed evidence plus an explicit human reconciliation decision.',
      'A future rollback may remove only the exact guest created by the approved plan, after verifying its server, node, guest type, guest ID and plan digest.',
      'Never delete persistent data volumes, DNS records, routes, certificates or host mappings unless the same plan created them and ownership is independently proven.',
      'Never retry or roll back automatically after an ambiguous effect; a rollback is a separate reviewed plan with its own backup evidence and approval.',
    ],
    executionAvailable: false as const,
  }
}
