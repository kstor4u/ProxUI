import mongoose from 'mongoose'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { HisAttentionEvent } from '../../models/HisAttentionEvent.js'
import { acknowledgeHisAttentionEvent } from './attention-events.js'
import { applyHisAttentionSignals, buildStatusObservationSignals } from './attention-feed.js'

const mongoUri = process.env.MONGODB_TEST_URI
const mongoDescribe = mongoUri ? describe : describe.skip
const owner = '507f1f77bcf86cd7994390c3'
const now = new Date('2026-12-27T12:00:00.000Z')
const at = (minute: number) => `2026-12-27T11:${String(minute).padStart(2, '0')}:00.000Z`
const signals = (state: string, minute: number) =>
  buildStatusObservationSignals({ jobId: `job-${minute}`, serviceId: 'proxui', guestId: 107, state, observedAt: at(minute) })
const apply = (state: string, minute: number) => applyHisAttentionSignals(owner, signals(state, minute), now)
const stored = async () => {
  const events = await HisAttentionEvent.find({ ownerId: owner }).lean()
  expect(events).toHaveLength(1)
  return events[0] as any
}
const acknowledge = async () => {
  const event = await stored()
  await acknowledgeHisAttentionEvent(owner, String(event._id), event.lastObservedAt)
}

mongoDescribe('HIS attention feed against MongoDB', () => {
  beforeAll(async () => {
    await mongoose.connect(mongoUri!, { serverSelectionTimeoutMS: 10_000 })
    await HisAttentionEvent.createIndexes()
  }, 30_000)
  beforeEach(async () => { await HisAttentionEvent.deleteMany({ ownerId: owner }) })
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await HisAttentionEvent.deleteMany({ ownerId: owner })
      await mongoose.disconnect()
    }
  })

  it('keeps an acknowledgement on repetition and reopens on worsening', async () => {
    await apply('stopped', 1)
    await acknowledge()
    await apply('stopped', 2)
    expect(await stored()).toMatchObject({ state: 'acknowledged', lastObservedAt: new Date(at(2)), firstObservedAt: new Date(at(1)) })
    await apply('failed', 3)
    expect(await stored()).toMatchObject({ state: 'active', severity: 'critical' })
  })

  it('resolves on positive evidence and reopens when the signal returns', async () => {
    await apply('failed', 1)
    await apply('unknown', 2)
    expect((await stored()).state).toBe('active')
    await apply('running', 3)
    expect((await stored()).state).toBe('resolved')
    await apply('failed', 4)
    expect((await stored()).state).toBe('active')
  })

  it('ignores an observation older than the stored one', async () => {
    await apply('failed', 5)
    await apply('running', 4)
    await apply('stopped', 3)
    expect(await stored()).toMatchObject({ state: 'active', severity: 'critical', lastObservedAt: new Date(at(5)) })
  })

  it('stays deduplicated under concurrent feeds', async () => {
    await Promise.all([apply('failed', 1), apply('failed', 1), apply('failed', 2)])
    expect((await stored()).lastObservedAt).toEqual(new Date(at(2)))
  })
})
