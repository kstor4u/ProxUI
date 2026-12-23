import type { ErrorRequestHandler } from 'express'
import { logSafeError } from './safe-error-log.js'

/** Last-resort API error boundary. Never expose stack traces or internal messages. */
export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error)
    return
  }
  logSafeError('Unhandled API request error:', error)
  res.status(500).json({ error: 'Une erreur interne est survenue.' })
}
