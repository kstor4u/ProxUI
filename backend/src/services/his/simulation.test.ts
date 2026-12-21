import { describe, expect, it } from 'vitest'
import { simulateHisInstallSelection } from './simulation.js'

describe('HIS install simulation', () => {
  it('explains automatically added dependencies and keeps execution disabled', () => {
    const result = simulateHisInstallSelection(['proxui'])
    expect(result.mode).toBe('simulation-only')
    expect(result.requested).toEqual(['proxui'])
    expect(result.automaticallyAdded.map((item) => item.id)).toContain('swag')
    expect(result.deploymentOrder.indexOf('swag')).toBeLessThan(result.deploymentOrder.indexOf('proxui'))
    expect(result.executionAvailable).toBe(false)
  })

  it('reports embedded services without inventing independent guests', () => {
    const result = simulateHisInstallSelection(['crowdsec', 'arr'])
    expect(result.embeddedServices).toEqual(expect.arrayContaining([
      { id: 'crowdsec', name: 'CrowdSec', guestId: 101 },
      { id: 'arr', name: 'ARR', guestId: 103 },
    ]))
  })

  it('shows optional integrations without turning them into requirements', () => {
    const result = simulateHisInstallSelection(['mail', 'swag'])
    expect(result.automaticallyAdded).toEqual([])
    expect(result.integrations).toEqual(expect.arrayContaining([
      expect.objectContaining({ service: 'mail', requires: 'swag' }),
    ]))
  })

  it('marks high-risk selections for human review', () => {
    const result = simulateHisInstallSelection(['maps'])
    expect(result.reviewRequired.map((item) => item.id)).toContain('maps')
  })

  it('does not perform an implicit selection for conditional dependencies', () => {
    const result = simulateHisInstallSelection(['maps'], { mapsAuth: 'basic', authEnabled: true })
    expect(result.deploymentOrder).toEqual(['maps'])
    expect(result.automaticallyAdded).toEqual([])
  })
})
