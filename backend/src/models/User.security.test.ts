import { describe, expect, it } from 'vitest'
import { User } from './User.js'

describe('User credential schema security invariants', () => {
  it('never selects password hashes or bootstrap markers by default', () => {
    expect(User.schema.path('passwordHash').options.select).toBe(false)
    expect(User.schema.path('isInitialAdmin').options.select).toBe(false)
  })

  it('constrains roles and gives session versions a non-negative zero default', () => {
    const role = User.schema.path('role')
    const sessionVersion = User.schema.path('sessionVersion')
    expect(role.options.enum).toEqual(['admin', 'user'])
    expect(sessionVersion.options).toMatchObject({ required: true, min: 0, default: 0 })
  })

  it('normalizes account email and enforces a unique index', () => {
    const email = User.schema.path('email')
    expect(email.options).toMatchObject({ required: true, unique: true, lowercase: true, trim: true })
  })
})
