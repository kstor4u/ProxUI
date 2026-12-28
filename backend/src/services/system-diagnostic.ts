/** Health diagnostic made of states only: no value, path, address or credential is ever returned. */
export type DiagnosticState = 'ok' | 'degraded' | 'unavailable' | 'disabled' | 'unknown'

export function classifyStorage(stats: { bavail: number; blocks: number } | null): DiagnosticState {
  if (!stats || !(stats.blocks > 0)) return 'unknown'
  return stats.bavail / stats.blocks < 0.1 ? 'degraded' : 'ok'
}

export function buildSystemDiagnostic(input: {
  databasePing: boolean
  hisAgent: { configured: boolean; available: boolean }
  hostNetworkAgentConfigured: boolean
  telegramConfigured: boolean
  production: boolean
  proxmoxAllowlistConfigured: boolean
  storage: { bavail: number; blocks: number } | null
}, now = new Date()) {
  const checks: Record<string, DiagnosticState> = {
    api: 'ok',
    database: input.databasePing ? 'ok' : 'unavailable',
    hisAgent: !input.hisAgent.configured ? 'disabled' : input.hisAgent.available ? 'ok' : 'unavailable',
    hostNetworkAgent: input.hostNetworkAgentConfigured ? 'unknown' : 'disabled',
    telegramWorker: input.telegramConfigured ? 'unknown' : 'disabled',
    storage: classifyStorage(input.storage),
    productionMode: input.production ? 'ok' : 'degraded',
    proxmoxAllowlist: input.proxmoxAllowlistConfigured ? 'ok' : 'degraded',
  }
  const states = Object.values(checks)
  return {
    schemaVersion: 1 as const,
    generatedAt: now.toISOString(),
    status: states.includes('unavailable') ? 'unavailable' as const : states.includes('degraded') ? 'degraded' as const : 'ok' as const,
    checks,
  }
}
