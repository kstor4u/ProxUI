import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextFunction, Request, Response } from 'express'
import { User } from '../models/User.js'
import { requireAdmin } from './require-admin.js'

vi.mock('../models/User.js', () => ({
  User: { findById: vi.fn() },
}))

function harness(userId?: string, sessionVersion?: number) {
  const req = { session: { userId, sessionVersion, destroy: vi.fn((cb) => cb?.()) } } as unknown as Request
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    clearCookie: vi.fn().mockReturnThis(),
  } as unknown as Response
  const next = vi.fn() as NextFunction
  return { req, res, next }
}

function mockUser(user: { role: 'admin' | 'user'; sessionVersion?: number } | null) {
  vi.mocked(User.findById).mockReturnValue({
    select: vi.fn().mockReturnValue({
      exec: vi.fn().mockResolvedValue(user),
    }),
  } as never)
}

function mockLookupFailure(error: Error) {
  vi.mocked(User.findById).mockReturnValue({
    select: vi.fn().mockReturnValue({
      exec: vi.fn().mockRejectedValue(error),
    }),
  } as never)
}

describe('requireAdmin', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects requests without a session', async () => {
    const h = harness()
    await requireAdmin(h.req, h.res, h.next)
    expect(h.res.status).toHaveBeenCalledWith(401)
    expect(h.next).not.toHaveBeenCalled()
  })

  it('rejects a deleted or invalid account', async () => {
    mockUser(null)
    const h = harness('missing-user')
    await requireAdmin(h.req, h.res, h.next)
    expect(h.res.status).toHaveBeenCalledWith(401)
    expect(h.next).not.toHaveBeenCalled()
  })

  it('rejects sessions invalidated by a role change', async () => {
    mockUser({ role: 'admin', sessionVersion: 3 })
    const h = harness('admin-1', 2)
    await requireAdmin(h.req, h.res, h.next)
    expect(h.res.status).toHaveBeenCalledWith(401)
    expect(h.req.session.destroy).toHaveBeenCalledOnce()
    expect(h.next).not.toHaveBeenCalled()
  })

  it('rejects regular users', async () => {
    mockUser({ role: 'user', sessionVersion: 0 })
    const h = harness('user-1')
    await requireAdmin(h.req, h.res, h.next)
    expect(h.res.status).toHaveBeenCalledWith(403)
    expect(h.next).not.toHaveBeenCalled()
  })

  it('allows administrators with a current session version', async () => {
    mockUser({ role: 'admin', sessionVersion: 2 })
    const h = harness('admin-1', 2)
    await requireAdmin(h.req, h.res, h.next)
    expect(h.next).toHaveBeenCalledOnce()
  })

  it('forwards database failures instead of granting privileged access', async () => {
    const failure = new Error('database unavailable')
    mockLookupFailure(failure)
    const h = harness('admin-1', 0)
    requireAdmin(h.req, h.res, h.next)
    await vi.waitFor(() => expect(h.next).toHaveBeenCalledWith(failure))
    expect(h.res.status).not.toHaveBeenCalled()
    expect(h.req.session.destroy).not.toHaveBeenCalled()
  })
})
