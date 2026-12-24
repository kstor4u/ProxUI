import { createHash } from 'node:crypto'
import { Types } from 'mongoose'
import { ServerConnection } from '../models/ServerConnection.js'
import { ApplicationDeploymentTemplate } from '../models/ApplicationDeploymentTemplate.js'
import { ApplicationCatalogEntry } from '../models/ApplicationCatalogEntry.js'
import { ApplicationSecret } from '../models/ApplicationSecret.js'
import { HisBackupVerification } from '../models/HisBackupVerification.js'
import { decryptSecret } from './security/crypto.js'
import { ProxmoxApiError, ProxmoxClient } from './proxmox/client.js'
import { mapWithConcurrency } from './proxmox/overview.js'
import { buildApplicationDeploymentPreview } from './application-deployment-preview.js'
import { collectApplicationDnsEvidence } from './application-dns-evidence.js'
import { collectApplicationTlsEvidence } from './application-tls-evidence.js'
import { persistApplicationDeploymentPreview } from './application-deployment-plans.js'
import { buildHisBackupSnapshotDigest } from './his/backup-verification.js'
import { validateApplicationTemplateParameters, type ApplicationTemplateSpec } from './application-template.js'
import { applicationResourceProfileSchema, type ApplicationResourceProfile } from './application-resource-profiles.js'

export class LiveDeploymentPreviewError extends Error {
  constructor(public readonly code: 'invalid' | 'not_found' | 'unavailable', message: string) {
    super(message)
    this.name = 'LiveDeploymentPreviewError'
  }
}

async function evaluateLiveBackupPolicy(input: {
  client: ProxmoxClient
  ownerId: string
  serverId: string
  node: string
  guestType: 'qemu' | 'lxc'
  guestId: number
  storageIds?: string[]
  storageInventoryComplete: boolean
  policy?: { required: boolean; maxAgeDays?: number; minimumArchives?: number }
  now: Date
}) {
  if (!input.policy) return { status: 'unknown' as const, digest: createHash('sha256').update('backup-policy:undeclared').digest('hex') }
  if (!input.policy.required) {
    const snapshot = { required: false }
    return { status: 'not_required' as const, digest: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex') }
  }
  if (!input.storageIds || !input.storageInventoryComplete
    || input.policy.maxAgeDays === undefined || input.policy.minimumArchives === undefined) {
    return { status: 'unknown' as const, digest: createHash('sha256').update(JSON.stringify({ policy: input.policy, evidence: 'incomplete' })).digest('hex') }
  }

  const storageResults = await mapWithConcurrency(input.storageIds.slice(0, 20), 2, async (storage) => {
    try {
      const backups = await input.client.getGuestBackups(input.node, input.guestType, input.guestId, storage)
      return { complete: Array.isArray(backups), backups: Array.isArray(backups) ? backups : [] }
    } catch {
      return { complete: false, backups: [] }
    }
  })
  const inventoryComplete = input.storageIds.length <= 20 && storageResults.every((result) => result.complete)
  const archives = storageResults.flatMap((result, index) => result.backups.map((backup) => ({
    serverId: input.serverId,
    node: input.node,
    storage: input.storageIds![index]!,
    volid: backup.volid,
    format: backup.format,
    size: backup.size,
    ctime: backup.ctime,
    vmid: backup.vmid ?? input.guestId,
  }))).filter((archive) => archive.vmid === input.guestId && typeof archive.volid === 'string' && archive.volid.length <= 512)
  const archiveDigests = [...new Set(archives.map((archive) => buildHisBackupSnapshotDigest(archive)))].sort()
  if (!inventoryComplete) {
    return { status: 'unknown' as const, digest: createHash('sha256').update(JSON.stringify({ policy: input.policy, archiveDigests, inventoryComplete })).digest('hex') }
  }
  if (archiveDigests.length < input.policy.minimumArchives) {
    return { status: 'non_compliant' as const, digest: createHash('sha256').update(JSON.stringify({ policy: input.policy, archiveDigests, status: 'insufficient-archives' })).digest('hex') }
  }

  const receipts = await HisBackupVerification.find({
    ownerId: input.ownerId,
    snapshotDigest: { $in: archiveDigests },
    method: { $in: ['proxmox-verify', 'application-check', 'restore-test'] },
    expiresAt: { $gt: input.now },
  }).select('snapshotDigest status evidenceLevel observedAt evidenceDigest').lean()
  const cutoff = input.now.getTime() - input.policy.maxAgeDays * 24 * 60 * 60 * 1000
  const latestBySnapshot = new Map<string, typeof receipts[number]>()
  for (const receipt of receipts) {
    const current = latestBySnapshot.get(receipt.snapshotDigest)
    if (!current || receipt.observedAt.getTime() > current.observedAt.getTime()) latestBySnapshot.set(receipt.snapshotDigest, receipt)
  }
  const latestReceipts = [...latestBySnapshot.values()]
  const freshVerified = latestReceipts.filter((receipt) =>
    receipt.status === 'verified'
    && ['integrity-verified', 'application-consistent', 'restore-tested'].includes(receipt.evidenceLevel)
    && receipt.observedAt.getTime() >= cutoff,
  )
  const failed = latestReceipts.some((receipt) => receipt.status === 'failed' || receipt.evidenceLevel === 'failed')
  const status = freshVerified.length >= input.policy.minimumArchives ? 'compliant' as const
    : failed || latestReceipts.some((receipt) => receipt.status === 'verified' && receipt.observedAt.getTime() < cutoff)
      ? 'non_compliant' as const : 'unknown' as const
  const digest = createHash('sha256').update(JSON.stringify({
    policy: input.policy,
    archiveDigests,
    receipts: latestReceipts.map((receipt) => ({
      snapshotDigest: receipt.snapshotDigest, status: receipt.status,
      evidenceLevel: receipt.evidenceLevel, observedAt: receipt.observedAt.toISOString(),
      evidenceDigest: receipt.evidenceDigest,
    })).sort((a, b) => a.snapshotDigest.localeCompare(b.snapshotDigest)),
    status,
  }), 'utf8').digest('hex')
  return { status, digest }
}

export async function createLiveApplicationDeploymentPreview(input: {
  ownerId: string
  actorId: string
  idempotencyKey: string
  templateId: string
  appVersion: string
  serverId: string
  node: string
  guestId: number
  parameters?: unknown
  resourceProfile?: ApplicationResourceProfile
  customResources?: unknown
  persist?: boolean
  allowedCidrs: string[]
  now?: Date
}) {
  if ((input.resourceProfile !== undefined && !applicationResourceProfileSchema.safeParse(input.resourceProfile).success)
    || (input.resourceProfile !== 'custom' && input.customResources !== undefined)
    || (input.resourceProfile === 'custom' && input.customResources === undefined)) {
    throw new LiveDeploymentPreviewError('invalid', 'Invalid resource profile selection.')
  }
  if (![input.ownerId, input.actorId, input.serverId].every(Types.ObjectId.isValid)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.idempotencyKey)
    || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(input.templateId)
    || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(input.appVersion)
    || !/^[A-Za-z0-9._-]{1,64}$/.test(input.node)
    || !Number.isSafeInteger(input.guestId) || input.guestId < 100 || input.guestId > 999999999) {
    throw new LiveDeploymentPreviewError('invalid', 'Invalid deployment preview request.')
  }

  const [template, connection] = await Promise.all([
    ApplicationDeploymentTemplate.findOne({ ownerId: input.ownerId, templateId: input.templateId, appVersion: input.appVersion }).lean(),
    ServerConnection.findOne({ _id: input.serverId, ownerId: input.ownerId })
      .select('+encryptedTokenSecret +encryptionIv +encryptionAuthTag'),
  ])
  if (!template || !connection) throw new LiveDeploymentPreviewError('not_found', 'Deployment template or Proxmox server not found.')

  const catalogEntry = await ApplicationCatalogEntry.findOne({
    ownerId: input.ownerId, appId: template.appId, version: template.appVersion,
  }).lean()
  if (!catalogEntry) throw new LiveDeploymentPreviewError('not_found', 'Application catalog definition not found.')

  let normalizedParameters: ReturnType<typeof validateApplicationTemplateParameters>
  try {
    normalizedParameters = validateApplicationTemplateParameters(
      template.spec as ApplicationTemplateSpec,
      input.parameters ?? {},
    )
  } catch {
    throw new LiveDeploymentPreviewError('invalid', 'Deployment template parameters are invalid or incomplete.')
  }
  const secretRefs = normalizedParameters.secretKeys
    .map((key) => normalizedParameters.values[key])
    .filter((value): value is { secretRef: string } => typeof value === 'object' && value !== null && 'secretRef' in value)
    .map((value) => value.secretRef)
  if (secretRefs.length) {
    const activeSecrets = await ApplicationSecret.find({
      ownerId: input.ownerId, secretRef: { $in: secretRefs }, revokedAt: null,
    }).select('secretRef').lean()
    if (new Set(activeSecrets.map((secret) => secret.secretRef)).size !== new Set(secretRefs).size) {
      throw new LiveDeploymentPreviewError('invalid', 'One or more secret references are missing or revoked.')
    }
  }
  const parameterDigest = createHash('sha256').update(JSON.stringify(normalizedParameters.values), 'utf8').digest('hex')

  let client: ProxmoxClient
  try {
    const tokenSecret = decryptSecret({
      ciphertext: connection.encryptedTokenSecret,
      iv: connection.encryptionIv,
      authTag: connection.encryptionAuthTag,
    })
    client = new ProxmoxClient({
      baseUrl: connection.baseUrl, username: connection.username, tokenId: connection.tokenId, tokenSecret,
    }, fetch, 8_000, input.allowedCidrs)
  } catch {
    throw new LiveDeploymentPreviewError('unavailable', 'Proxmox credentials or destination could not be validated.')
  }

  try {
    const nodes = await client.getNodes()
    const safeNodes = nodes.filter((item) => item && typeof item.node === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(item.node))
    const targetNode = safeNodes.find((item) => item.node === input.node && item.status === 'online')
    if (!targetNode) throw new LiveDeploymentPreviewError('unavailable', 'Target node is not present and online in the live Proxmox inventory.')

    const [versionResult, statusResult, storageResult, networkResult, guestInventory] = await Promise.all([
      client.getVersion().then((value) => ({ value })).catch(() => ({ value: undefined })),
      client.getNodeStatus(input.node).then((value) => ({ value })).catch(() => ({ value: undefined })),
      client.getNodeStorage(input.node).then((value) => ({ value })).catch(() => ({ value: undefined })),
      client.getNodeNetwork(input.node).then((value) => ({ value })).catch(() => ({ value: undefined })),
      mapWithConcurrency(safeNodes, 3, async (node) => {
        const [qemu, lxc] = await Promise.allSettled([client.getNodeQemu(node.node), client.getNodeLxc(node.node)])
        return {
          complete: qemu.status === 'fulfilled' && lxc.status === 'fulfilled',
          ids: [
            ...(qemu.status === 'fulfilled' ? qemu.value.map((guest) => guest.vmid) : []),
            ...(lxc.status === 'fulfilled' ? lxc.value.map((guest) => guest.vmid) : []),
          ],
          allocatedVcpu: [
            ...(qemu.status === 'fulfilled' ? qemu.value.map((guest) => guest.maxcpu) : []),
            ...(lxc.status === 'fulfilled' ? lxc.value.map((guest) => guest.maxcpu) : []),
          ],
        }
      }),
    ])

    const guestInventoryComplete = safeNodes.length === nodes.length && guestInventory.every((item) => item.complete)
    const existingGuestIds = guestInventoryComplete ? guestInventory.flatMap((item) => item.ids).sort((a, b) => a - b) : undefined
    const nodeGuests = guestInventory[safeNodes.findIndex((item) => item.node === input.node)]
    const allocated = nodeGuests?.complete && nodeGuests.allocatedVcpu.every((value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
      ? nodeGuests.allocatedVcpu.reduce<number>((sum, value) => sum + (value as number), 0)
      : undefined
    const availableVcpu = allocated !== undefined && Number.isSafeInteger(targetNode.maxcpu) && targetNode.maxcpu! > 0
      ? Math.max(0, targetNode.maxcpu! - allocated)
      : undefined

    const storageClasses = storageResult.value
      ?.filter((item) => item.active === 1 && item.enabled !== 0 && typeof item.storage === 'string'
        && /^[A-Za-z0-9_.-]{1,64}$/.test(item.storage) && typeof item.avail === 'number' && Number.isFinite(item.avail) && item.avail >= 0)
      .map((item) => ({ id: item.storage, type: item.type, availableGiB: Math.floor(item.avail! / (1024 ** 3)) }))
      ?.sort((a, b) => a.id.localeCompare(b.id))
    const bridges = networkResult.value
      ?.filter((item) => item.type === 'bridge' && typeof item.iface === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(item.iface))
      .map((item) => ({
        name: item.iface,
        ...(item.bridge_vlan_aware === true || item.bridge_vlan_aware === 1 ? { vlanAware: true }
          : item.bridge_vlan_aware === false || item.bridge_vlan_aware === 0 ? { vlanAware: false } : {}),
      }))
      ?.sort((a, b) => a.name.localeCompare(b.name))
    const cpuModel = statusResult.value?.cpuinfo?.model?.toLowerCase()
    const architecture = cpuModel && /\b(?:arm|cortex|neoverse)\b/.test(cpuModel) ? 'arm64'
      : cpuModel && /\b(?:intel|amd|xeon|epyc)\b/.test(cpuModel) ? 'amd64' : undefined
    const memoryFree = statusResult.value?.memory?.free
    const availableMemoryMiB = typeof memoryFree === 'number' && Number.isFinite(memoryFree) && memoryFree >= 0
      ? Math.floor(memoryFree / (1024 ** 2))
      : undefined

    const dependencies = await ApplicationCatalogEntry.find({ ownerId: input.ownerId, trustState: 'trusted' })
      .select('appId version dependencies definitionDigest')
      .lean()
    const dependencyCatalog = dependencies.map((entry) => ({
      appId: entry.appId, version: entry.version,
      dependencies: [...entry.dependencies].sort((a, b) => a.appId.localeCompare(b.appId) || a.versionConstraint.localeCompare(b.versionConstraint)),
    })).sort((a, b) => a.appId.localeCompare(b.appId) || a.version.localeCompare(b.version))
    const catalogDigest = createHash('sha256').update(JSON.stringify({
      root: { definitionDigest: catalogEntry.definitionDigest, trustState: catalogEntry.trustState },
      template: { specDigest: template.specDigest, trustState: template.trustState },
      dependencies: dependencies.map((entry) => ({
        appId: entry.appId, version: entry.version, definitionDigest: entry.definitionDigest, trustState: entry.trustState,
      })).sort((a, b) => a.appId.localeCompare(b.appId) || a.version.localeCompare(b.version)),
    }), 'utf8').digest('hex')
    const trustState = template.trustState === 'rejected' || catalogEntry.trustState === 'rejected'
      ? 'rejected'
      : template.trustState === 'trusted' && catalogEntry.trustState === 'trusted' ? 'trusted' : 'unverified'

    const dnsRequirements = (template.spec as ApplicationTemplateSpec).integrations?.dns ?? []
    const dnsEvidence = trustState === 'trusted' && dnsRequirements.length > 0
      ? await collectApplicationDnsEvidence(dnsRequirements, { now: input.now })
      : undefined
    const tlsRequirements = (template.spec as ApplicationTemplateSpec).integrations?.tls ?? []
    const tlsEvidence = trustState === 'trusted' && tlsRequirements.length > 0
      ? await collectApplicationTlsEvidence(tlsRequirements, { now: input.now })
      : undefined

    const backupPolicyEvaluation = await evaluateLiveBackupPolicy({
      client,
      ownerId: input.ownerId,
      serverId: String(connection._id),
      node: input.node,
      guestType: template.spec.guestType,
      guestId: input.guestId,
      storageIds: storageClasses?.map((storage) => storage.id),
      storageInventoryComplete: storageResult.value !== undefined && storageClasses !== undefined
        && storageClasses.length === storageResult.value.filter((item) => item.active === 1 && item.enabled !== 0).length,
      policy: (template.spec as ApplicationTemplateSpec).backupPolicy,
      now: input.now ?? new Date(),
    })

    const inventoryFacts = {
      serverId: String(connection._id), node: input.node, proxmoxVersion: versionResult.value?.version,
      maxCpu: targetNode.maxcpu, architecture, availableVcpu, availableMemoryMiB, storageClasses, bridges,
      existingGuestIds, guestInventoryComplete,
    }
    const snapshotDigest = createHash('sha256').update(JSON.stringify(inventoryFacts), 'utf8').digest('hex')
    const preview = buildApplicationDeploymentPreview({
      resourceProfile: input.resourceProfile ?? 'minimal',
      customResources: input.customResources,
      template: {
        templateId: template.templateId,
        appId: template.appId,
        appVersion: template.appVersion,
        specDigest: template.specDigest,
        spec: template.spec as Parameters<typeof buildApplicationDeploymentPreview>[0]['template']['spec'],
      },
      catalog: {
        definitionDigest: catalogDigest,
        trustState,
        architectures: catalogEntry.architectures,
        guestTypes: catalogEntry.guestTypes,
        compatibility: catalogEntry.compatibility,
      },
      inventory: {
        snapshotDigest,
        serverId: String(connection._id),
        node: input.node,
        proxmoxVersion: versionResult.value?.version,
        architecture,
        availableVcpu,
        availableMemoryMiB,
        storageClasses,
        bridges,
        existingGuestIds,
        // Host port ownership is not exposed by the read-only Proxmox API inventory used here.
        usedHostPorts: undefined,
      },
      target: { guestId: input.guestId },
      dependencyCatalog,
      backupPolicyStatus: backupPolicyEvaluation.status,
      backupPolicyDigest: backupPolicyEvaluation.digest,
      parameterDigest,
      dnsEvidence,
      tlsEvidence,
      now: input.now,
    })

    const freshness = {
      generatedAt: preview.generatedAt,
      expiresAt: preview.expiresAt,
      templateDigest: template.specDigest,
      catalogDigest,
      inventoryDigest: snapshotDigest,
      target: { serverId: String(connection._id), node: input.node, guestType: template.spec.guestType, guestId: input.guestId },
      policyDigest: preview.policyDigest,
      parameterDigest,
    }
    if (input.persist === false) return { plan: null, reused: false, preview, freshness }
    const persisted = await persistApplicationDeploymentPreview(
      input.ownerId, input.actorId, input.idempotencyKey, preview, freshness, input.now,
    )
    return { ...persisted, preview, freshness }
  } catch (error) {
    if (error instanceof LiveDeploymentPreviewError) throw error
    if (error instanceof ProxmoxApiError) throw new LiveDeploymentPreviewError('unavailable', error.message)
    throw new LiveDeploymentPreviewError('unavailable', 'Unable to build a complete live Proxmox deployment preview.')
  }
}
