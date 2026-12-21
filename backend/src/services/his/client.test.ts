import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Reply = { status: number; json: unknown }
const agent = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; path: string; body?: Record<string, unknown> }>,
  handler: (() => ({ status: 500, json: {} })) as (
    method: string, path: string, body?: Record<string, unknown>,
  ) => Reply,
}))

vi.mock('node:https', () => ({
  request: (url: URL, options: { method: string }, callback: (response: EventEmitter) => void) => {
    const request = new EventEmitter() as EventEmitter & Record<string, unknown>
    request.setTimeout = () => request
    request.destroy = () => request
    request.end = (payload?: Buffer) => {
      const body = payload ? JSON.parse(payload.toString('utf8')) as Record<string, unknown> : undefined
      agent.calls.push({ method: options.method, path: url.pathname, body })
      const reply = agent.handler(options.method, url.pathname, body)
      const response = new EventEmitter() as EventEmitter & { statusCode?: number }
      response.statusCode = reply.status
      queueMicrotask(() => {
        callback(response)
        response.emit('data', Buffer.from(JSON.stringify(reply.json)))
        response.emit('end')
      })
    }
    return request
  },
}))

vi.mock('node:fs', () => ({
  lstatSync: () => ({ isFile: () => true, isSymbolicLink: () => false, mode: 0o600, uid: process.getuid?.() ?? 0 }),
  readFileSync: () => Buffer.from('pem'),
}))

vi.mock('../../config/env.js', () => ({
  env: {
    HIS_AGENT_URL: 'https://10.10.10.1:9443',
    HIS_AGENT_CA_FILE: '/run/secrets/ca.crt',
    HIS_AGENT_CERT_FILE: '/run/secrets/client.crt',
    HIS_AGENT_KEY_FILE: '/run/secrets/client.key',
    HIS_AGENT_ALLOWED_CIDRS: ['10.10.10.0/24'],
  },
}))

vi.mock('./target.js', () => ({ validateHisAgentBaseUrl: () => 'https://10.10.10.1:9443' }))

import {
  assertJobMatches,
  getHisAgentStatus,
  getHisStatusJob,
  resetHisJobReuseForTests,
  submitHisStatusJob,
  type HisAgentJob,
} from './client.js'

const JOB_A = '11111111-1111-4111-8111-111111111111'
const JOB_B = '22222222-2222-4222-8222-222222222222'
const NOW = '2026-12-21T10:00:00.000Z'

function job(overrides: Partial<HisAgentJob> & { jobId: string; requestId: string }): HisAgentJob {
  return {
    serviceId: 'swag', operation: 'status', status: 'running', createdAt: NOW, updatedAt: NOW, ...overrides,
  }
}

describe('HIS agent client', () => {
  beforeEach(() => {
    agent.calls.length = 0
    resetHisJobReuseForTests()
  })

  it('reuses a probe that is still queued or running instead of submitting another', async () => {
    agent.handler = (method, path, body) => {
      if (method === 'POST') return { status: 202, json: job({ jobId: JOB_A, requestId: String(body?.requestId) }) }
      return { status: 200, json: job({ jobId: JOB_A, requestId: agent.calls[0]?.body?.requestId as string }) }
    }
    const first = await submitHisStatusJob('swag')
    const second = await submitHisStatusJob('swag')
    expect(second.jobId).toBe(first.jobId)
    expect(agent.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('submits a new probe once the previous one has finished', async () => {
    let posts = 0
    agent.handler = (method, _path, body) => {
      if (method === 'POST') {
        posts += 1
        return { status: 202, json: job({ jobId: posts === 1 ? JOB_A : JOB_B, requestId: String(body?.requestId) }) }
      }
      return { status: 200, json: job({ jobId: JOB_A, requestId: agent.calls[0]?.body?.requestId as string, status: 'failed', error: 'status_probe_failed' }) }
    }
    await submitHisStatusJob('swag')
    const second = await submitHisStatusJob('swag')
    expect(second.jobId).toBe(JOB_B)
    expect(posts).toBe(2)
  })

  it('coalesces simultaneous submissions for the same service', async () => {
    agent.handler = (_method, _path, body) => ({ status: 202, json: job({ jobId: JOB_A, requestId: String(body?.requestId) }) })
    const [a, b] = await Promise.all([submitHisStatusJob('swag'), submitHisStatusJob('swag')])
    expect(a.jobId).toBe(b.jobId)
    expect(agent.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('caches agent availability so page loads do not hammer the agent', async () => {
    agent.handler = (_method, path) => path === '/health'
      ? { status: 200, json: { status: 'ok', protocolVersion: 1 } }
      : { status: 200, json: { protocolVersion: 1, operations: ['status'], services: ['swag'] } }
    const [first, second] = await Promise.all([getHisAgentStatus(), getHisAgentStatus()])
    const third = await getHisAgentStatus()
    expect(first).toEqual({ available: true, services: ['swag'] })
    expect(second).toEqual(first)
    expect(third).toEqual(first)
    expect(agent.calls).toHaveLength(2)
  })

  it('caches an outage only briefly', async () => {
    vi.useFakeTimers()
    try {
      agent.handler = () => ({ status: 503, json: { error: 'down' } })
      expect((await getHisAgentStatus()).available).toBe(false)
      const callsAfterFirst = agent.calls.length
      await getHisAgentStatus()
      expect(agent.calls.length).toBe(callsAfterFirst)
      vi.advanceTimersByTime(3_500)
      await getHisAgentStatus()
      expect(agent.calls.length).toBeGreaterThan(callsAfterFirst)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects a submission answered with a different service', async () => {
    agent.handler = (_method, _path, body) => ({ status: 202, json: job({ jobId: JOB_A, requestId: String(body?.requestId), serviceId: 'dns' }) })
    await expect(submitHisStatusJob('swag')).rejects.toMatchObject({ code: 'response_invalid' })
  })

  it('rejects a job lookup answered with another job id', async () => {
    agent.handler = () => ({ status: 200, json: job({ jobId: JOB_B, requestId: JOB_B }) })
    await expect(getHisStatusJob(JOB_A, 'swag')).rejects.toMatchObject({ code: 'response_invalid' })
  })

  it('rejects a completed status result for the wrong Proxmox guest', () => {
    const mismatched: HisAgentJob = {
      ...job({ jobId: JOB_A, requestId: JOB_A, status: 'succeeded' }),
      result: {
        schemaVersion: 1,
        requestId: JOB_A,
        result: { schemaVersion: 1, serviceId: 'swag', operation: 'status', guestId: 102, state: 'running', components: [], observedAt: NOW },
      },
    }
    expect(() => assertJobMatches(mismatched, { jobId: JOB_A, serviceId: 'swag' })).toThrow()
  })

  it('accepts a completed status result for the catalogue guest', () => {
    const matching: HisAgentJob = {
      ...job({ jobId: JOB_A, requestId: JOB_A, status: 'succeeded' }),
      result: {
        schemaVersion: 1,
        requestId: JOB_A,
        result: { schemaVersion: 1, serviceId: 'swag', operation: 'status', guestId: 101, state: 'running', components: [], observedAt: NOW },
      },
    }
    expect(assertJobMatches(matching, { jobId: JOB_A, serviceId: 'swag' })).toEqual(matching)
  })

  it('rejects a result whose identity differs from its job', () => {
    const base = job({ jobId: JOB_A, requestId: JOB_A, status: 'succeeded' })
    const tampered: HisAgentJob = {
      ...base,
      result: {
        schemaVersion: 1,
        requestId: JOB_A,
        result: { schemaVersion: 1, serviceId: 'dns', operation: 'status', guestId: 109, state: 'running', components: [], observedAt: NOW },
      },
    }
    expect(() => assertJobMatches(tampered, { jobId: JOB_A })).toThrow()
  })
})
