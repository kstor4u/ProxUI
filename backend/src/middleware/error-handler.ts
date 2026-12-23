import type { ErrorRequestHandler } from 'express'

/** Last-resort API error boundary. Never expose stack traces or internal messages. */
export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error)
    return
  }
  const errorType = error instanceof Error ? error.name : 'UnknownError'
  console.error('Unhandled API request error:', errorType)
  res.status(500).json({ error: 'Une erreur interne est survenue.' })
}
