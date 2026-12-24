import { describe, expect, it } from 'vitest'
import {
  canSubmitMutationReconciliation,
  isMutationEvidenceDigest,
  isSafeMutationEvidenceReference,
  mutationReconciliationConfirmation,
} from './proxmoxMutationReconciliation.js'

describe('Proxmox mutation reconciliation UI validation', () => {
  it('accepts only HTTPS evidence references without credentials, query or fragment', () => {
    expect(isSafeMutationEvidenceReference('https://evidence.example/review/1')).toBe(true)
    for (const value of [
      'http://evidence.example/review/1',
      'file:///etc/passwd',
      'https://user:secret@evidence.example/review/1',
      'https://evidence.example/review/1?token=secret',
      'https://evidence.example/review/1#private',
      'https://evidence.example/' + 'a'.repeat(500),
      'not-a-url',
    ]) expect(isSafeMutationEvidenceReference(value)).toBe(false)
  })

  it('accepts only a lowercase 64-character SHA-256 digest', () => {
    expect(isMutationEvidenceDigest('a'.repeat(64))).toBe(true)
    expect(isMutationEvidenceDigest('A'.repeat(64))).toBe(false)
    expect(isMutationEvidenceDigest('a'.repeat(63))).toBe(false)
    expect(isMutationEvidenceDigest('g'.repeat(64))).toBe(false)
  })

  it('requires an exact operation-bound confirmation and rejects locked or repeated records', () => {
    const operationId = 'e3b2a1c0-7f6e-4d5c-8b9a-0123456789ab'
    const base = {
      operationId,
      alreadyReconciled: false,
      evidenceRef: 'https://evidence.example/review/1',
      evidenceDigest: 'a'.repeat(64),
      note: '',
      confirmation: mutationReconciliationConfirmation(operationId),
      saving: false,
    }
    expect(canSubmitMutationReconciliation(base)).toBe(true)
    expect(canSubmitMutationReconciliation({ ...base, confirmation: 'RECONCILE other-operation' })).toBe(false)
    expect(canSubmitMutationReconciliation({ ...base, alreadyReconciled: true })).toBe(false)
    expect(canSubmitMutationReconciliation({ ...base, saving: true })).toBe(false)
    expect(canSubmitMutationReconciliation({ ...base, note: 'x'.repeat(1001) })).toBe(false)
  })
})
