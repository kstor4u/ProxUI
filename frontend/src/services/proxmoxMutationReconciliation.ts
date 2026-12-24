export function isSafeMutationEvidenceReference(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

export function isMutationEvidenceDigest(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value)
}

export function mutationReconciliationConfirmation(operationId: string): string {
  return operationId ? 'RECONCILE ' + operationId : ''
}

export function canSubmitMutationReconciliation(input: {
  operationId: string
  alreadyReconciled: boolean
  evidenceRef: string
  evidenceDigest: string
  note: string
  confirmation: string
  saving: boolean
}): boolean {
  return Boolean(
    input.operationId &&
    !input.alreadyReconciled &&
    !input.saving &&
    input.note.length <= 1000 &&
    isSafeMutationEvidenceReference(input.evidenceRef) &&
    isMutationEvidenceDigest(input.evidenceDigest) &&
    input.confirmation === mutationReconciliationConfirmation(input.operationId),
  )
}
