import { beforeEach, describe, expect, it, vi } from 'vitest'

const { create, find } = vi.hoisted(() => ({ create: vi.fn(), find: vi.fn() }))
vi.mock('../models/ApplicationDeploymentPlanEvent.js', () => ({
  ApplicationDeploymentPlanEvent: { create, find },
}))
import { appendApplicationDeploymentPlanEvent, listApplicationDeploymentPlanEvents } from './application-deployment-plan-events.js'

const ownerId = '507f1f77bcf86cd799439011'
const planId = '507f1f77bcf86cd799439013'
const digest = 'a'.repeat(64)

describe('deployment plan timeline events', () => {
  beforeEach(() => vi.clearAllMocks())

  it('stores only bounded event metadata', async () => {
    create.mockResolvedValue({ type: 'preview.created' })
    await appendApplicationDeploymentPlanEvent({ ownerId, planId, type: 'preview.created', planDigest: digest })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      ownerId, planId, type: 'preview.created', planDigest: digest, staleReasons: [],
    }))
  })

  it('rejects invalid identities, digests and unbounded reason metadata', async () => {
    await expect(appendApplicationDeploymentPlanEvent({ ownerId: 'bad', planId, type: 'preview.created', planDigest: digest })).rejects.toThrow()
    await expect(appendApplicationDeploymentPlanEvent({ ownerId, planId, type: 'preview.created', planDigest: 'secret' })).rejects.toThrow()
    await expect(appendApplicationDeploymentPlanEvent({ ownerId, planId, type: 'preview.invalidated', planDigest: digest, staleReasons: ['x'.repeat(80)] })).rejects.toThrow()
  })

  it('lists events with owner and plan scope and hides actor identifiers', async () => {
    const query = { select: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue([]) }
    find.mockReturnValue(query)
    await listApplicationDeploymentPlanEvents(ownerId, planId, 20)
    expect(find).toHaveBeenCalledWith({ ownerId, planId })
    expect(query.select).toHaveBeenCalledWith('-ownerId -actorId')
    expect(query.limit).toHaveBeenCalledWith(20)
  })
})
