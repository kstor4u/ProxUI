import { afterEach, describe, expect, it, vi } from 'vitest'
import { logSafeError } from './safe-error-log.js'

afterEach(() => vi.restoreAllMocks())

describe('logSafeError', () => {
  it('never writes exception message, stack or attacker-controlled name', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const secret = 'mongodb://admin:database-password@db.internal/proxui'
    const error = new Error(secret)
    error.name = secret
    error.stack = secret
    logSafeError('Database startup failed.', error)
    expect(log).toHaveBeenCalledWith('Database startup failed.', 'Error')
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
  })
  it('labels non-Error values without serializing them', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const secret = { token: 'must-not-be-logged' }
    logSafeError('Request failed.', secret)
    expect(log).toHaveBeenCalledWith('Request failed.', 'UnknownError')
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret.token)
  })
})
