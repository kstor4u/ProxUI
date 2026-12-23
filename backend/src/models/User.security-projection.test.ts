import { describe, expect, it } from 'vitest'
import { User } from './User.js'

describe('User schema security projections', () => {
  it('never includes password hashes or bootstrap privilege markers by default', () => {
    expect(User.schema.path('passwordHash').options).toMatchObject({ required: true, select: false })
    expect(User.schema.path('isInitialAdmin').options.select).toBe(false)
  })
  it('keeps session invalidation version non-negative and required', () => {
    expect(User.schema.path('sessionVersion').options).toMatchObject({ required: true, default: 0, min: 0 })
  })
})
