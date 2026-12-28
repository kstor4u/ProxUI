import mongoose from 'mongoose'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { HisAttentionEvent } from '../../models/HisAttentionEvent.js'
import { upsertHisAttentionEvent, type HisAttentionObservationInput } from '../hisAttentionEvents.js'
import { acknowledgeHisAttentionEvent, listHisAttentionEvents, reopenHisAttentionEvent } from './attention-events.js'

const mongoUri = process.env.MONGODB_TEST_URI
const mongoDescribe = mongoUri ? describe : describe.skip

const ownerA = '507f1f77bcf86cd7994390a1'
const ownerB = '507f1f77bcf86cd7994390b2'
const day = 24 * 60 * 60 * 1000
const now = new Date('2026-12-27T12:00:00.000Z')
const page = { limit: 50, offset: 0 }

const observation: HisAttentionObservationInput = {
  source: 'proxmox',
  category: 'storage',
  code: 'storage-capacity-high',
  severity: 'high',
  target: { serverId: 'server-1', targetType: 'server', targetId: 'server-1' },
  firstObservedAt: '2026-12-27T10:00:00.000Z',
  lastObservedAt: '2026-12-27T10:05:00.000Z',
  freshness: 'fresh',
  coverage: 'complete',
  state: 'active',
  summary: 'Storage capacity is high',
  sourceRef: { kind: 'storage-observation', id: 'observation-1' },
}

async function seed(ownerId: string, input = observation) {
  const event = await upsertHisAttentionEvent(ownerId, input, now)
  return { id: String(event?._id), seenAt: new Date(input.lastObservedAt) }
}

mongoDescribe('HIS attention events against MongoDB', () => {
  beforeAll(async () => {
    if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for this suite')
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10_000 })
    await HisAttentionEvent.createIndexes()
  }, 30_000)

  beforeEach(async () => {
    await HisAttentionEvent.deleteMany({ ownerId: { $in: [ownerA, ownerB] } })
  })

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await HisAttentionEvent.deleteMany({ ownerId: { $in: [ownerA, ownerB] } })
      await mongoose.disconnect()
    }
  })

  it('keeps one event across concurrent identical observations', async () => {
    await Promise.all(Array.from({ length: 24 }, () => upsertHisAttentionEvent(ownerA, observation, now)))
    expect(await HisAttentionEvent.countDocuments({ ownerId: ownerA })).toBe(1)
  })

  it('deduplicates later observations without losing the first provenance', async () => {
    await seed(ownerA)
    await seed(ownerA, {
      ...observation,
      firstObservedAt: '2026-12-27T11:00:00.000Z',
      lastObservedAt: '2026-12-27T11:05:00.000Z',
      sourceRef: { kind: 'storage-observation', id: 'observation-2' },
    })
    const { events, total } = await listHisAttentionEvents(ownerA, page)
    expect(total).toBe(1)
    expect(events[0]).toMatchObject({
      firstObservedAt: new Date(observation.firstObservedAt),
      lastObservedAt: new Date('2026-12-27T11:05:00.000Z'),
      sourceRef: observation.sourceRef,
    })
  })

  it('never lets one owner read or decide the event of another', async () => {
    const a = await seed(ownerA)
    await seed(ownerB)
    expect((await listHisAttentionEvents(ownerB, page)).total).toBe(1)
    await expect(acknowledgeHisAttentionEvent(ownerB, a.id, a.seenAt)).rejects.toMatchObject({ code: 'not_found' })
    await expect(reopenHisAttentionEvent(ownerB, a.id, a.seenAt)).rejects.toMatchObject({ code: 'not_found' })
    expect((await HisAttentionEvent.findById(a.id))?.state).toBe('active')
  })

  it('applies only one of several concurrent acknowledgements', async () => {
    const a = await seed(ownerA)
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => acknowledgeHisAttentionEvent(ownerA, a.id, a.seenAt)),
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
  })

  it('reopens an acknowledged event and refuses a stale decision', async () => {
    const a = await seed(ownerA)
    await expect(acknowledgeHisAttentionEvent(ownerA, a.id, a.seenAt)).resolves.toMatchObject({ state: 'acknowledged' })
    await expect(reopenHisAttentionEvent(ownerA, a.id, a.seenAt)).resolves.toMatchObject({ state: 'active' })
    await seed(ownerA, { ...observation, lastObservedAt: '2026-12-27T11:05:00.000Z' })
    await expect(acknowledgeHisAttentionEvent(ownerA, a.id, a.seenAt)).rejects.toMatchObject({ code: 'conflict' })
  })

  it('bounds retention from the last observation with a TTL index', async () => {
    const a = await seed(ownerA)
    const stored = await HisAttentionEvent.findById(a.id)
    expect(stored?.expiresAt.getTime()).toBe(a.seenAt.getTime() + 30 * day)
    const indexes = await HisAttentionEvent.collection.indexes()
    expect(indexes).toContainEqual(expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }))
  })
})
