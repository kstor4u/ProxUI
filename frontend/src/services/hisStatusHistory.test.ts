import { describe, expect, it } from 'vitest'
import { buildHisStatusTransitions } from './hisStatusHistory.js'

describe('HIS status history transitions', () => {
  it('detects service state changes and component-only changes per guest', () => {
    const transitions = buildHisStatusTransitions([
      {
        jobId: 'job-2', serviceId: 'swag', guestId: 101, state: 'degraded',
        observedAt: '2026-12-22T00:10:00.000Z',
        components: [{ name: 'nginx', state: 'running' }, { name: 'acme', state: 'failed' }],
      },
      {
        jobId: 'job-1', serviceId: 'swag', guestId: 101, state: 'running',
        observedAt: '2026-12-22T00:00:00.000Z',
        components: [{ name: 'nginx', state: 'running' }, { name: 'acme', state: 'running' }],
      },
      {
        jobId: 'job-3', serviceId: 'docker', guestId: 103, state: 'running',
        observedAt: '2026-12-22T00:15:00.000Z',
        components: [{ name: 'docker', state: 'running' }],
      },
    ])
    expect(transitions).toHaveLength(1)
    expect(transitions[0]).toMatchObject({
      serviceId: 'swag',
      fromState: 'running',
      toState: 'degraded',
      componentChanges: [{ name: 'acme', fromState: 'running', toState: 'failed' }],
    })
  })

  it('does not report unchanged observations and bounds transition output', () => {
    const observations = Array.from({ length: 40 }, (_, index) => ({
      jobId: `job-${index}`,
      serviceId: 'docker',
      guestId: 103,
      state: index % 2 ? 'running' : 'stopped',
      observedAt: new Date(Date.parse('2026-12-22T00:00:00.000Z') + index * 1000).toISOString(),
      components: [{ name: 'docker', state: 'running' }],
    }))
    expect(buildHisStatusTransitions([observations[0], { ...observations[0], jobId: 'same-state', observedAt: '2026-12-22T00:00:01.000Z' }])).toHaveLength(0)
    expect(buildHisStatusTransitions(observations)).toHaveLength(30)
  })
})
