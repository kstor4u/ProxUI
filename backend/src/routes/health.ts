import { Router } from 'express'
import mongoose from 'mongoose'
import { env } from '../config/env.js'
import { statfs } from 'node:fs/promises'
import { requireAuth } from '../middleware/require-auth.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { getHisAgentStatus } from '../services/his/client.js'
import { buildSystemDiagnostic } from '../services/system-diagnostic.js'

export const healthRouter = Router()

export function isDatabaseReady(readyState: number): boolean {
  return readyState === 1
}

export function buildReadinessSnapshot(input: {
  databaseReady: boolean
  hisAgentConfigured: boolean
  hisAgentV2Enabled: boolean
  hostNetworkAgentConfigured: boolean
}) {
  return {
    status: input.databaseReady ? 'ready' as const : 'not_ready' as const,
    checks: {
      api: 'ready' as const,
      database: input.databaseReady ? 'ready' as const : 'unavailable' as const,
      hisAgent: input.hisAgentConfigured ? 'configured' as const : 'disabled' as const,
      hisAgentV2: input.hisAgentV2Enabled ? 'enabled' as const : 'disabled' as const,
      hostNetworkAgent: input.hostNetworkAgentConfigured ? 'configured' as const : 'disabled' as const,
    },
    timestamp: new Date().toISOString(),
  }
}

healthRouter.get('/', (_req, res) => {
  res.json({ status: 'ok', service: 'proxos-api', timestamp: new Date().toISOString() })
})

// Readiness is distinct from liveness and reports no connection string or credential material.
healthRouter.get('/ready', (_req, res) => {
  const snapshot = buildReadinessSnapshot({
    databaseReady: isDatabaseReady(mongoose.connection.readyState),
    hisAgentConfigured: Boolean(env.HIS_AGENT_URL),
    hisAgentV2Enabled: env.HIS_AGENT_V2_PREFLIGHT_ENABLED,
    hostNetworkAgentConfigured: Boolean(env.HOST_NETWORK_SOCKET_PATH),
  })
  res.setHeader('Cache-Control', 'no-store')
  res.status(snapshot.status === 'ready' ? 200 : 503).json(snapshot)
})

healthRouter.get('/diagnostic', requireAuth, requireAdmin, asyncHandler(async (_req, res) => {
  const [databasePing, agent, storage] = await Promise.all([
    isDatabaseReady(mongoose.connection.readyState)
      ? mongoose.connection.db!.admin().ping().then(() => true, () => false)
      : Promise.resolve(false),
    getHisAgentStatus().catch(() => ({ available: false })),
    statfs(process.cwd()).catch(() => null),
  ])
  res.setHeader('Cache-Control', 'no-store')
  res.json(buildSystemDiagnostic({
    databasePing,
    hisAgent: { configured: Boolean(env.HIS_AGENT_URL), available: agent.available },
    hostNetworkAgentConfigured: Boolean(env.HOST_NETWORK_SOCKET_PATH),
    telegramConfigured: Boolean(env.TELEGRAM_BOT_TOKEN),
    production: env.NODE_ENV === 'production',
    proxmoxAllowlistConfigured: env.PROXMOX_ALLOWED_CIDRS.length > 0,
    storage,
  }))
}))
