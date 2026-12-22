import { describe, expect, it } from 'vitest'
import { isDatabaseReady } from './health.js'

describe('ProxUI readiness checks', () => {
  it('reports readiness only for an established database connection', () => {
    expect(isDatabaseReady(1)).toBe(true)
    expect(isDatabaseReady(0)).toBe(false)
    expect(isDatabaseReady(2)).toBe(false)
    expect(isDatabaseReady(3)).toBe(false)
  })
})
