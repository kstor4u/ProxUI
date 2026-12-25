import { describe, expect, it } from 'vitest'
import { runApplicationDeploymentBatch } from './application-deployment-batch-runner.js'

type Result = { index: number; status: 'created' | 'failed' | 'skipped' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('application deployment batch scheduler', () => {
  it('limits active work and preserves input order', async () => {
    const items = [0, 1, 2, 3, 4]
    const release = deferred<void>()
    const started = deferred<void>()
    let startedCount = 0
    let active = 0
    let peak = 0

    const pending = runApplicationDeploymentBatch(
      items, 2, false,
      async (item, index): Promise<Result> => {
        active += 1
        peak = Math.max(peak, active)
        startedCount += 1
        if (startedCount === 2) started.resolve()
        if (index < 2) await release.promise
        active -= 1
        return { index, status: 'created' as const }
      },
      (result) => result.status === 'failed',
      (_item, index) => ({ index, status: 'skipped' as const }),
    )

    await started.promise
    expect(peak).toBe(2)
    release.resolve()
    const results = await pending
    expect(results.map((result) => result.index)).toEqual(items)
    expect(results.every((result) => result.status === 'created')).toBe(true)
    expect(peak).toBeLessThanOrEqual(2)
  })

  it('stops scheduling after a failure but lets already-running work finish', async () => {
    const secondStarted = deferred<void>()
    const releaseSecond = deferred<void>()
    const items = [0, 1, 2, 3, 4]

    const pending = runApplicationDeploymentBatch(
      items, 2, true,
      async (_item, index): Promise<Result> => {
        if (index === 0) return { index, status: 'failed' as const }
        if (index === 1) {
          secondStarted.resolve()
          await releaseSecond.promise
        }
        return { index, status: 'created' as const }
      },
      (result) => result.status === 'failed',
      (_item, index) => ({ index, status: 'skipped' as const }),
    )

    await secondStarted.promise
    await Promise.resolve()
    releaseSecond.resolve()
    const results = await pending
    expect(results).toEqual([
      { index: 0, status: 'failed' },
      { index: 1, status: 'created' },
      { index: 2, status: 'skipped' },
      { index: 3, status: 'skipped' },
      { index: 4, status: 'skipped' },
    ])
  })

  it('continues scheduling when stop-on-failure is disabled', async () => {
    const results = await runApplicationDeploymentBatch(
      [0, 1, 2], 2, false,
      async (_item, index): Promise<Result> => ({ index, status: index === 1 ? 'failed' : 'created' }),
      (result) => result.status === 'failed',
      (_item, index) => ({ index, status: 'skipped' as const }),
    )
    expect(results.map((result) => result.status)).toEqual(['created', 'failed', 'created'])
  })

  it('rejects invalid concurrency', async () => {
    await expect(runApplicationDeploymentBatch([], 0, false, async () => 1, () => false, () => 0)).rejects.toThrow()
  })
})
