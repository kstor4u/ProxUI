import type { Request, Response, NextFunction } from 'express'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Browser CSRF defense for cookie-authenticated API mutations.
 * Require the exact configured Origin and a non-simple custom header; browsers
 * must preflight that header, and CORS only grants the configured frontend origin.
 */
export function csrfProtection(frontendOrigin: string | readonly string[]) {
  const allowedOrigins = new Set(typeof frontendOrigin === 'string' ? [frontendOrigin] : frontendOrigin)
  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(req.method)) {
      next()
      return
    }

    const origin = req.get('origin')
    const requestMarker = req.get('x-proxos-request')
    const fetchSite = req.get('sec-fetch-site')

    if (
      !origin || !allowedOrigins.has(origin) ||
      requestMarker !== '1' ||
      fetchSite === 'cross-site'
    ) {
      res.status(403).json({ error: 'Requête non autorisée.' })
      return
    }

    next()
  }
}
