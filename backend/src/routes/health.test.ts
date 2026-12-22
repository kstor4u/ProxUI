import { describe, expect, it, vi } from 'vitest'

vi.mock('../config/env.js', () => ({
  env: {
    HIS_AGENT_URL: '',
    HIS_AGENT_V2_PREFLIGHT_ENABLED: false,
    HOST_NETWORK_SOCKET_PATH: '',
  },
}))

import { buildReadinessSnapshot, isDatabaseReady } from './health.js'

describe('ProxUI readiness checks', () => {
  it('reports readiness only for an established database connection', () => {
    expect(isDatabaseReady(1)).toBe(true)
    expect(isDatabaseReady(0)).toBe(false)
    expect(isDatabaseReady(2)).toBe(false)
    expect(isDatabaseReady(3)).toBe(false)
  })

  it('reports optional agents as configured or disabled without exposing credentials', () => {
    expect(buildReadinessSnapshot({
      databaseReady: true,
      hisAgentConfigured: true,
      hisAgentV2Enabled: false,
      hostNetworkAgentConfigured: false,
    })).toMatchObject({
      status: 'ready',
      checks: {
        api: 'ready',
        database: 'ready',
        hisAgent: 'configured',
        hisAgentV2: 'disabled',
        hostNetworkAgent: 'disabled',
      },
    })
  })

  it('does not report ready when the database is unavailable', () => {
    expect(buildReadinessSnapshot({
      databaseReady: false,
      hisAgentConfigured: false,
      hisAgentV2Enabled: false,
      hostNetworkAgentConfigured: false,
    }).status).toBe('not_ready')
  })
})
