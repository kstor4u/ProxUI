export type HisRestorePreviewCheckState = 'passed' | 'blocked' | 'unknown'
export type HisRestorePreviewCheck = {
  code: 'target-id' | 'target-storage' | 'capacity' | 'network-bridges' | 'dependencies'
  state: HisRestorePreviewCheckState
  summary: string
}

export type HisBackupRestorePreviewInput = {
  archive: {
    volid: string
    node: string
    storage: string
    sizeBytes?: number
    guestType: 'qemu' | 'lxc'
    sourceVmid: number
    networkBridges?: string[]
    dependencies?: string[]
  }
  target: {
    node: string
    storage: string
    storageEnabled?: boolean
    availableBytes?: number
    existingVmids?: number[]
    availableBridges?: string[]
    knownServices?: string[]
  }
  targetVmid: number
}

/** Read-only, deterministic preview. Unknown inventory never becomes an implicit pass. */
export function buildHisBackupRestorePreview(input: HisBackupRestorePreviewInput) {
  const { archive, target } = input
  const checks: HisRestorePreviewCheck[] = []

  const validArchive = typeof archive.volid === 'string' && archive.volid.length > 0 &&
    archive.volid.length <= 512 && /^[A-Za-z0-9._-]{1,64}:.+$/.test(archive.volid)
  checks.push({
    code: 'target-id',
    state: !Number.isSafeInteger(input.targetVmid) || input.targetVmid < 100
      ? 'blocked'
      : target.existingVmids === undefined ? 'unknown'
        : target.existingVmids.includes(input.targetVmid) ? 'blocked' : validArchive ? 'passed' : 'blocked',
    summary: !validArchive ? 'Archive identity is invalid.'
      : target.existingVmids === undefined ? 'Target ID availability is unknown.'
        : target.existingVmids.includes(input.targetVmid) ? 'Target guest ID already exists.' : 'Target guest ID is available.',
  })

  checks.push({
    code: 'target-storage',
    state: target.storageEnabled === undefined ? 'unknown' : target.storageEnabled ? 'passed' : 'blocked',
    summary: target.storageEnabled === undefined ? 'Target storage availability is unknown.'
      : target.storageEnabled ? 'Target storage is enabled.' : 'Target storage is unavailable.',
  })

  checks.push({
    code: 'capacity',
    state: archive.sizeBytes === undefined || target.availableBytes === undefined
      ? 'unknown'
      : archive.sizeBytes <= target.availableBytes ? 'passed' : 'blocked',
    summary: archive.sizeBytes === undefined || target.availableBytes === undefined
      ? 'Archive size or free target capacity is unknown.'
      : archive.sizeBytes <= target.availableBytes ? 'Known free capacity covers the archive size.'
        : 'Known free capacity is insufficient for the archive size.',
  })

  const requiredBridges = [...new Set(archive.networkBridges ?? [])]
  checks.push({
    code: 'network-bridges',
    state: !requiredBridges.length ? 'passed'
      : target.availableBridges === undefined ? 'unknown'
        : requiredBridges.every((bridge) => target.availableBridges!.includes(bridge)) ? 'passed' : 'blocked',
    summary: !requiredBridges.length ? 'No source network bridge requirements were recorded.'
      : target.availableBridges === undefined ? 'Target bridge inventory is unknown.'
        : requiredBridges.every((bridge) => target.availableBridges!.includes(bridge))
          ? 'All recorded source bridges exist on the target.' : 'One or more source bridges are missing on the target.',
  })

  const dependencies = [...new Set(archive.dependencies ?? [])]
  checks.push({
    code: 'dependencies',
    state: !dependencies.length ? 'passed'
      : target.knownServices === undefined ? 'unknown'
        : dependencies.every((dependency) => target.knownServices!.includes(dependency)) ? 'passed' : 'unknown',
    summary: !dependencies.length ? 'No service dependencies were recorded.'
      : target.knownServices === undefined ? 'Dependency inventory is unknown.'
        : dependencies.every((dependency) => target.knownServices!.includes(dependency))
          ? 'All declared dependencies are present in the inventory; runtime health is not proven.'
          : 'One or more dependencies are absent from the inventory.',
  })

  const blockers = checks.filter((check) => check.state === 'blocked').map((check) => check.code)
  const unknowns = checks.filter((check) => check.state === 'unknown').map((check) => check.code)
  return {
    schemaVersion: 1 as const,
    target: { node: target.node, storage: target.storage, guestType: archive.guestType, vmid: input.targetVmid },
    source: { node: archive.node, storage: archive.storage, volid: archive.volid, sourceVmid: archive.sourceVmid },
    checks,
    blockers,
    unknowns,
    readyForHumanReview: blockers.length === 0 && unknowns.length === 0,
    executionAvailable: false as const,
    generatedAt: undefined as string | undefined,
    precautions: [
      'This preview does not reserve the target ID or storage capacity.',
      'Archive size is not a guarantee of final restored disk allocation.',
      'Network and dependency checks reflect inventory only, not connectivity or application health.',
      'A separate administrator review is required before any restore operation.',
    ],
  }
}
