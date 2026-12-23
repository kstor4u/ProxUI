import { afterEach, describe, expect, it, vi } from 'vitest'
import { errorHandler } from './error-handler.js'

afterEach(() => vi.restoreAllMocks())

describe('API error handler logging', () => {
  it('logs only the exception type and never its message or stack', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = { headersSent: false, status: vi.fn().mockReturnThis(), json: vi.fn() }
    const secret = 'pve-api-token-secret-value'
    const error = new Error('upstream rejected Authorization: PVEAPIToken=admin!proxui=' + secret)
    error.stack = 'Error: ' + secret
    error.name = secret

    errorHandler(error, {} as never, res as never, vi.fn())

    expect(log).toHaveBeenCalledOnce()
    expect(log).toHaveBeenCalledWith('Unhandled API request error:', 'Error')
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
    expect(res.status).toHaveBeenCalledWith(500)
    expect(res.json).toHaveBeenCalledWith({ error: 'Une erreur interne est survenue.' })
  })

  it('passes errors onward after headers have been sent without logging them', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const next = vi.fn()
    const error = new Error('sensitive failure')
    errorHandler(error, {} as never, { headersSent: true } as never, next)
    expect(next).toHaveBeenCalledWith(error)
    expect(log).not.toHaveBeenCalled()
  })
})
