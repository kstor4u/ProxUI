/** Run a bounded batch while preserving input order and optionally stopping new work after a failure. */
export async function runApplicationDeploymentBatch<T, R, S>(
  items: T[],
  concurrency: number,
  stopOnFailure: boolean,
  execute: (item: T, index: number) => Promise<R>,
  isFailure: (result: R) => boolean,
  skipped: (item: T, index: number) => S,
): Promise<Array<R | S>> {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
    throw new Error('Invalid batch concurrency')
  }
  const results = new Array<R | S>(items.length)
  let cursor = 0
  let stopScheduling = false

  async function worker() {
    while (true) {
      const index = cursor++
      if (index >= items.length) return
      const item = items[index]!
      if (stopScheduling) {
        results[index] = skipped(item, index)
        continue
      }
      const result = await execute(item, index)
      results[index] = result
      if (stopOnFailure && isFailure(result)) stopScheduling = true
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()))
  return results
}
