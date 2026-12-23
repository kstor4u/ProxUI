import type { Request, Response, NextFunction } from 'express'
import { User } from '../models/User.js'
import { asyncHandler } from './async-handler.js'

export const requireAuth = asyncHandler(async (
  req: Request,
  res: Response,
  _next: NextFunction,
) => {
  const userId = req.session.userId
  if (!userId) {
    res.status(401).json({ error: 'Authentification requise.' })
    return
  }

  // A deleted account or a changed session version invalidates the old cookie.
  const user = await User.findById(userId).select('sessionVersion deletionPendingAt').exec()
  if (!user || user.deletionPendingAt || (req.session.sessionVersion ?? 0) !== user.sessionVersion) {
    req.session.destroy(() => undefined)
    res.clearCookie('proxos.sid', { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/' })
    res.status(401).json({ error: 'Session invalide.' })
    return
  }

  _next()
})
