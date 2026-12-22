import { describe, expect, it } from 'vitest'
import { HisOperatorChangePlanDraft } from './HisOperatorChangePlanDraft.js'

describe('HIS operator change plan draft indexes', () => {
  it('supports owner-scoped active status reconciliation and chronological listing', () => {
    const indexes = HisOperatorChangePlanDraft.schema.indexes().map(([keys]) => keys)
    expect(indexes).toContainEqual({ ownerId: 1, status: 1, createdAt: -1 })
    expect(indexes).toContainEqual({ ownerId: 1, createdAt: -1 })
  })

  it('keeps idempotency unique per owner, preview and request key', () => {
    const index = HisOperatorChangePlanDraft.schema.indexes().find(([keys]) =>
      JSON.stringify(keys) === JSON.stringify({ ownerId: 1, previewId: 1, idempotencyKey: 1 }),
    )
    expect(index?.[1]).toMatchObject({ unique: true })
  })

  it('stores the immutable source job, snapshot and review timestamps', () => {
    expect(HisOperatorChangePlanDraft.schema.path('sourceJobId')).toBeDefined()
    expect(HisOperatorChangePlanDraft.schema.path('routeSnapshotDigest')).toBeDefined()
    expect(HisOperatorChangePlanDraft.schema.path('sourceObservedAt')).toBeDefined()
    expect(HisOperatorChangePlanDraft.schema.path('sourceReviewedAt')).toBeDefined()
    for (const field of ['sourceJobId', 'routeSnapshotDigest', 'sourceObservedAt', 'sourceReviewedAt']) {
      expect(HisOperatorChangePlanDraft.schema.path(field)?.options.immutable).toBe(true)
    }
  })
})
