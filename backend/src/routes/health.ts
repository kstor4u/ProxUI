import { Router } from 'express'
import mongoose from 'mongoose'

export const healthRouter = Router()

export function isDatabaseReady(readyState: number): boolean {
  return readyState === 1
}

healthRouter.get('/', (_req, res) => {
  res.json({ status: 'ok', service: 'proxos-api', timestamp: new Date().toISOString() })
})

// Readiness is distinct from liveness and reports no connection string or database details.
healthRouter.get('/ready', (_req, res) => {
  const databaseReady = isDatabaseReady(mongoose.connection.readyState)
  res.setHeader('Cache-Control', 'no-store')
  res.status(databaseReady ? 200 : 503).json({
    status: databaseReady ? 'ready' : 'not_ready',
    checks: { api: 'ready', database: databaseReady ? 'ready' : 'unavailable' },
    timestamp: new Date().toISOString(),
  })
})
