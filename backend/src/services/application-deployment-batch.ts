export type ApplicationDeploymentBatchPreviewItem = {
  idempotencyKey: string
  serverId: string
  node: string
  guestId: number
}

export type ApplicationDeploymentBatchConflict = {
  code: 'duplicate_target' | 'duplicate_idempotency_key'
  firstIndex: number
  duplicateIndex: number
}

/** Detect ambiguous duplicate work before any live inventory request is scheduled. */
export function findApplicationDeploymentBatchConflicts(
  items: ApplicationDeploymentBatchPreviewItem[],
): ApplicationDeploymentBatchConflict[] {
  const targets = new Map<string, number>()
  const idempotencyKeys = new Map<string, number>()
  const conflicts: ApplicationDeploymentBatchConflict[] = []

  items.forEach((item, index) => {
    const target = JSON.stringify([item.serverId, item.node, item.guestId])
    const firstTargetIndex = targets.get(target)
    if (firstTargetIndex !== undefined) {
      conflicts.push({ code: 'duplicate_target', firstIndex: firstTargetIndex, duplicateIndex: index })
    } else {
      targets.set(target, index)
    }

    const firstKeyIndex = idempotencyKeys.get(item.idempotencyKey)
    if (firstKeyIndex !== undefined) {
      conflicts.push({ code: 'duplicate_idempotency_key', firstIndex: firstKeyIndex, duplicateIndex: index })
    } else {
      idempotencyKeys.set(item.idempotencyKey, index)
    }
  })

  return conflicts
}
