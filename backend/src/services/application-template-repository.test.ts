import { beforeEach, describe, expect, it, vi } from 'vitest'

const { find, countDocuments, create, findOneAndUpdate } = vi.hoisted(() => ({
  find: vi.fn(), countDocuments: vi.fn(), create: vi.fn(), findOneAndUpdate: vi.fn(),
}))
vi.mock('../models/ApplicationDeploymentTemplate.js', () => ({
  ApplicationDeploymentTemplate: { find, countDocuments, create, findOneAndUpdate },
}))

import { createApplicationDeploymentTemplate, decideApplicationDeploymentTemplateTrust, listApplicationDeploymentTemplates } from './application-template-repository.js'

const ownerId = '507f1f77bcf86cd799439011'
const actorId = '507f1f77bcf86cd799439012'
const template = {
  schemaVersion: 1, templateId: 'paperless-default', appId: 'paperless-ngx', appVersion: '2.14.7',
  guestType: 'lxc', architecture: 'amd64',
  resources: { minimum: { vcpu: 1, memoryMiB: 512, diskGiB: 10 }, recommended: { vcpu: 2, memoryMiB: 2048, diskGiB: 40 } },
  disk: { storageClass: 'ssd', sizeGiB: 40 }, network: { bridge: 'vmbr0', firewall: true },
  ports: [], volumes: [], dependencies: [],
  parameters: [{ key: 'APP_URL', type: 'string', required: true, description: 'Public URL' }],
}
function query(value: unknown) {
  return { select: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), skip: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(value) }
}

describe('application template repository', () => {
  beforeEach(() => vi.clearAllMocks())

  it('scopes template searches to the owner and bounds pagination', async () => {
    const rows = [{ templateId: 'paperless-default' }]
    find.mockReturnValue(query(rows))
    countDocuments.mockResolvedValue(1)
    await expect(listApplicationDeploymentTemplates(ownerId, { q: 'paperless', appId: 'paperless-ngx', trustState: 'unverified', limit: 20, offset: 0 }))
      .resolves.toMatchObject({ templates: rows, total: 1 })
    const filter = find.mock.calls[0][0]
    expect(filter.ownerId).toBe(ownerId)
    expect(filter.appId).toBe('paperless-ngx')
    expect(filter.trustState).toBe('unverified')
    expect(filter.$or).toHaveLength(2)
  })

  it('creates templates as unverified and non-executable with creator provenance', async () => {
    create.mockImplementation(async (value) => value)
    const result = await createApplicationDeploymentTemplate(ownerId, actorId, template)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ ownerId, createdBy: actorId, trustState: 'unverified', executionAvailable: false }))
    expect(result.executionAvailable).toBe(false)
  })

  it('binds trust decisions to owner, immutable version and exact specification digest', async () => {
    const updated = { templateId: 'paperless-default', trustState: 'trusted' }
    findOneAndUpdate.mockReturnValue(query(updated))
    await expect(decideApplicationDeploymentTemplateTrust({
      ownerId, templateId: 'paperless-default', appVersion: '2.14.7',
      specDigest: 'a'.repeat(64), decision: 'trust',
    })).resolves.toEqual(updated)
    expect(findOneAndUpdate).toHaveBeenCalledWith({
      ownerId, templateId: 'paperless-default', appVersion: '2.14.7', specDigest: 'a'.repeat(64),
    }, { $set: { trustState: 'trusted' } }, { new: true, runValidators: true })
  })

  it('rejects malformed trust-decision identities and digests before querying', async () => {
    const invalid = [
      { ownerId: 'bad' },
      { templateId: '../paperless' },
      { appVersion: '2.14' },
      { specDigest: 'not-a-digest' },
      { decision: 'execute' },
    ]
    for (const patch of invalid) {
      await expect(decideApplicationDeploymentTemplateTrust({
        ownerId, templateId: 'paperless-default', appVersion: '2.14.7',
        specDigest: 'a'.repeat(64), decision: 'trust', ...patch,
      } as Parameters<typeof decideApplicationDeploymentTemplateTrust>[0])).rejects.toThrow()
    }
    expect(findOneAndUpdate).not.toHaveBeenCalled()
  })

  it('does not trust a changed or missing template when the digest compare-and-set matches no row', async () => {
    findOneAndUpdate.mockReturnValue(query(null))
    await expect(decideApplicationDeploymentTemplateTrust({
      ownerId, templateId: 'paperless-default', appVersion: '2.14.7',
      specDigest: 'b'.repeat(64), decision: 'trust',
    })).resolves.toBeNull()
  })

  it('rejects invalid owner and actor IDs before persistence', async () => {
    await expect(listApplicationDeploymentTemplates('bad', { limit: 10, offset: 0 })).rejects.toThrow()
    await expect(createApplicationDeploymentTemplate(ownerId, 'bad', template)).rejects.toThrow()
    expect(create).not.toHaveBeenCalled()
  })
})
