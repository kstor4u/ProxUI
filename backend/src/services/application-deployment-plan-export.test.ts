import { describe, expect, it } from 'vitest'
import { renderApplicationDeploymentPlanExport } from './application-deployment-plan-export.js'

const plan = () => ({
  _id: '507f1f77bcf86cd799439013',
  planDigest: 'e'.repeat(64),
  status: 'preview' as const,
  staleReasons: [],
  createdAt: '2026-12-22T12:00:00.000Z',
  expiresAt: '2026-12-22T12:05:00.000Z',
  preview: {
    schemaVersion: 1 as const,
    template: { templateId: 'paperless-default', appId: 'paperless', version: '2.14.7', digest: 'a'.repeat(64) },
    target: { serverId: 'server-1', node: 'pve-1', guestType: 'lxc' as const, guestId: 204 },
    inventoryDigest: 'c'.repeat(64), catalogDigest: 'b'.repeat(64), policyDigest: 'd'.repeat(64), parameterDigest: '1'.repeat(64),
    planDigest: 'e'.repeat(64),
    generatedAt: '2026-12-22T12:00:00.000Z',
    expiresAt: '2026-12-22T12:05:00.000Z',
    checks: [{ code: 'cpu', state: 'passed' as const, summary: 'CPU available' }],
    blockers: [], unknowns: [], readyForReview: true,
    dependencyOrder: ['postgresql@16.2.0', 'paperless@2.14.7'],
    effects: ['Create one guest'], risks: ['Capacity can change'], rollback: ['No change applied'],
    executionAvailable: false as const,
  },
})

describe('deployment plan exports', () => {
  it('exports a whitelisted JSON dossier without internal bindings', () => {
    const result = JSON.parse(renderApplicationDeploymentPlanExport(plan(), 'json'))
    expect(result.plan.digest).toBe('e'.repeat(64))
    expect(result.executionAvailable).toBe(false)
    expect(result).not.toHaveProperty('ownerId')
    expect(result).not.toHaveProperty('freshness')
  })

  it('renders a readable Markdown review artifact', () => {
    const result = renderApplicationDeploymentPlanExport(plan(), 'markdown')
    expect(result).toContain('# ProxUI deployment preview')
    expect(result).toContain('## Checks')
    expect(result).toContain('This is a review artifact only')
  })

  it('rejects unknown fields so secrets cannot enter exports', () => {
    expect(() => renderApplicationDeploymentPlanExport({
      ...plan(), secret: 'plaintext',
    }, 'json')).toThrow()
  })
})
