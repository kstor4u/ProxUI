import { describe, expect, it, vi } from 'vitest'
import type { Request, Response, NextFunction } from 'express'
import { noStore } from './no-store.js'

describe('noStore middleware', () => {
  it('disables caching before continuing the request', () => {
    const res = { setHeader: vi.fn() } as unknown as Response
    const next = vi.fn() as NextFunction
    noStore({} as Request, res, next)
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
    expect(next).toHaveBeenCalledOnce()
  })
})
