import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextFunction, Request, Response } from 'express'
import { User } from '../models/User.js'
import { requireAuth } from './require-auth.js'

vi.mock('../models/User.js', () => ({
  User: { findById: vi.fn() },
}))

function harness(userId?: string, sessionVersion?: number) {
  const req = {
    session: { userId, sessionVersion, destroy: vi.fn((cb) => cb?.()) },
  } as unknown as Request
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    clearCookie: vi.fn().mockReturnThis(),
  } as unknown as Response
  const next = vi.fn() as NextFunction
  return { req, res, next }
}

function mockVersion(sessionVersion: number | null, deletionPendingAt = false) {
  vi.mocked(User.findById).mockReturnValue({
    select: vi.fn().mockReturnValue({
      exec: vi.fn().mockResolvedValue(sessionVersion === null ? null : { sessionVersion, deletionPendingAt: deletionPendingAt ? new Date() : null }),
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

describe('requireAuth', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects requests without a session', async () => {
    const h = harness()
    await requireAuth(h.req, h.res, h.next)
    expect(h.res.status).toHaveBeenCalledWith(401)
    expect(h.next).not.toHaveBeenCalled()
  })

  it('rejects deleted accounts and destroys their sessions', async () => {
    mockVersion(null)
    const h = harness('deleted-user')
    await requireAuth(h.req, h.res, h.next)
    expect(h.res.status).toHaveBeenCalledWith(401)
    expect(h.req.session.destroy).toHaveBeenCalledOnce()
    expect(h.res.clearCookie).toHaveBeenCalledWith('proxos.sid', expect.objectContaining({ httpOnly: true, sameSite: 'strict', path: '/', secure: expect.any(Boolean) }))
    expect(h.next).not.toHaveBeenCalled()
  })

  it('rejects sessions invalidated by a role change', async () => {
    mockVersion(4)
    const h = harness('user-1', 3)
    await requireAuth(h.req, h.res, h.next)
    expect(h.res.status).toHaveBeenCalledWith(401)
    expect(h.req.session.destroy).toHaveBeenCalledOnce()
    expect(h.next).not.toHaveBeenCalled()
  })

  it('rejects sessions for accounts with pending data erasure', async () => {
    mockVersion(2, true)
    const h = harness('user-1', 2)
    await requireAuth(h.req, h.res, h.next)
    expect(h.res.status).toHaveBeenCalledWith(401)
    expect(h.req.session.destroy).toHaveBeenCalledOnce()
    expect(h.next).not.toHaveBeenCalled()
  })

  it('allows a current session', async () => {
    mockVersion(2)
    const h = harness('user-1', 2)
    await requireAuth(h.req, h.res, h.next)
    expect(h.next).toHaveBeenCalledOnce()
  })

  it('treats a legacy session as version zero', async () => {
    mockVersion(0)
    const h = harness('user-1')
    await requireAuth(h.req, h.res, h.next)
    expect(h.next).toHaveBeenCalledOnce()
  })

  it('forwards database failures instead of allowing an unverified session', async () => {
    const failure = new Error('database unavailable')
    mockLookupFailure(failure)
    const h = harness('user-1', 0)
    requireAuth(h.req, h.res, h.next)
    await vi.waitFor(() => expect(h.next).toHaveBeenCalledWith(failure))
    expect(h.res.status).not.toHaveBeenCalled()
    expect(h.req.session.destroy).not.toHaveBeenCalled()
  })
})
