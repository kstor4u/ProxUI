import { beforeEach, describe, expect, it, vi } from 'vitest'

const { create, find, findOne, updateOne, encryptSecret, decryptSecret } = vi.hoisted(() => ({
  create: vi.fn(), find: vi.fn(), findOne: vi.fn(), updateOne: vi.fn(),
  encryptSecret: vi.fn(), decryptSecret: vi.fn(),
}))
vi.mock('../models/ApplicationSecret.js', () => ({
  ApplicationSecret: { create, find, findOne, updateOne },
}))
vi.mock('./security/crypto.js', () => ({ encryptSecret, decryptSecret }))

import {
  assertApplicationSecretReferencesActive,
  createApplicationSecret,
  listApplicationSecretMetadata,
  resolveApplicationSecret,
  revokeApplicationSecret,
} from './application-secrets.js'

const ownerId = '507f1f77bcf86cd799439011'
const otherOwnerId = '507f1f77bcf86cd799439012'
const secretRef = '00000000-0000-4000-8000-000000000001'
function query(value: unknown) {
  return { select: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(value) }
}

describe('application secret references', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    encryptSecret.mockReturnValue({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' })
    decryptSecret.mockReturnValue('never-return-this-over-http')
  })

  it('encrypts before persistence and returns metadata without secret material', async () => {
    create.mockImplementation(async (value) => ({ ...value, createdAt: new Date('2026-12-22T00:00:00Z') }))
    const result = await createApplicationSecret(ownerId, 'Database password', 'plaintext-password')
    expect(encryptSecret).toHaveBeenCalledWith('plaintext-password')
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, name: 'Database password', ciphertext: 'cipher', iv: 'iv', authTag: 'tag',
    }))
    expect(result).not.toHaveProperty('ciphertext')
    expect(result).not.toHaveProperty('iv')
    expect(result).not.toHaveProperty('authTag')
    expect(result).not.toHaveProperty('value')
    expect(result).not.toHaveProperty('plaintext')
    expect(result.secretRef).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('lists only owner-scoped active metadata and never selects encrypted fields', async () => {
    const rows = [{ secretRef, name: 'db', createdAt: new Date() }]
    find.mockReturnValue(query(rows))
    await expect(listApplicationSecretMetadata(ownerId)).resolves.toEqual(rows)
    expect(find).toHaveBeenCalledWith({ ownerId, revokedAt: null })
    expect(find.mock.results[0].value.select).toHaveBeenCalledWith('secretRef name createdAt updatedAt')
  })

  it('resolves encrypted material only through an owner-scoped internal lookup', async () => {
    findOne.mockReturnValue(query({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }))
    await expect(resolveApplicationSecret(ownerId, secretRef)).resolves.toBe('never-return-this-over-http')
    expect(findOne).toHaveBeenCalledWith({ ownerId, secretRef, revokedAt: null })
    expect(decryptSecret).toHaveBeenCalledWith({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' })
  })

  it('does not resolve a reference belonging to another owner', async () => {
    findOne.mockReturnValue(query(null))
    await expect(resolveApplicationSecret(otherOwnerId, secretRef)).rejects.toThrow('Secret reference not found')
  })

  it('validates active references for one owner without selecting or decrypting secret material', async () => {
    find.mockReturnValue(query([{ secretRef }]))
    await expect(assertApplicationSecretReferencesActive(ownerId, [secretRef, secretRef])).resolves.toBeUndefined()
    expect(find).toHaveBeenCalledWith({ ownerId, secretRef: { $in: [secretRef] }, revokedAt: null })
    expect(find.mock.results[0].value.select).toHaveBeenCalledWith('secretRef')
    expect(decryptSecret).not.toHaveBeenCalled()
  })

  it('fails closed for missing, revoked, foreign-owner and malformed references', async () => {
    find.mockReturnValue(query([]))
    await expect(assertApplicationSecretReferencesActive(ownerId, [secretRef])).rejects.toThrow('Secret reference not found')
    await expect(assertApplicationSecretReferencesActive(otherOwnerId, [secretRef])).rejects.toThrow('Secret reference not found')
    await expect(assertApplicationSecretReferencesActive(ownerId, ['not-a-uuid'])).rejects.toThrow('Invalid secret reference list')
    expect(decryptSecret).not.toHaveBeenCalled()
  })

  it('revokes an active owner-scoped reference without returning secret data', async () => {
    updateOne.mockResolvedValue({ modifiedCount: 1 })
    await expect(revokeApplicationSecret(ownerId, secretRef)).resolves.toBe(true)
    expect(updateOne).toHaveBeenCalledWith(
      { ownerId, secretRef, revokedAt: null },
      { $set: { revokedAt: expect.any(Date) } },
    )
  })

  it('rejects invalid owners, labels, oversized values and malformed references', async () => {
    await expect(createApplicationSecret('bad', 'db', 'value')).rejects.toThrow()
    await expect(createApplicationSecret(ownerId, 'invalid/name', 'value')).rejects.toThrow('Invalid secret name')
    await expect(createApplicationSecret(ownerId, 'db', 'x'.repeat(16385))).rejects.toThrow('Invalid secret value')
    await expect(resolveApplicationSecret(ownerId, 'not-a-uuid')).rejects.toThrow('Invalid secret reference')
    expect(create).not.toHaveBeenCalled()
  })
  it('does not list revoked references or decrypt a revoked reference', async () => {
    find.mockReturnValue(query([]))
    await expect(listApplicationSecretMetadata(ownerId)).resolves.toEqual([])
    expect(find).toHaveBeenCalledWith({ ownerId, revokedAt: null })

    findOne.mockReturnValue(query(null))
    await expect(resolveApplicationSecret(ownerId, secretRef)).rejects.toThrow('Secret reference not found')
    expect(decryptSecret).not.toHaveBeenCalled()
  })

  it('treats a repeated or concurrent revocation as not found', async () => {
    updateOne.mockResolvedValue({ modifiedCount: 0 })
    await expect(revokeApplicationSecret(ownerId, secretRef)).resolves.toBe(false)
    expect(updateOne).toHaveBeenCalledWith(
      { ownerId, secretRef, revokedAt: null },
      { $set: { revokedAt: expect.any(Date) } },
    )
  })

  it('never attempts persistence when encryption fails', async () => {
    encryptSecret.mockImplementation(() => { throw new Error('encryption unavailable') })
    await expect(createApplicationSecret(ownerId, 'db', 'plaintext-password'))
      .rejects.toThrow('encryption unavailable')
    expect(create).not.toHaveBeenCalled()
  })

})
