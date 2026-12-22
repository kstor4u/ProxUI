import { describe, expect, it } from 'vitest'
import {
  evaluateApplicationDeploymentPreviewFreshness,
  type ApplicationDeploymentPreviewCurrentState,
  type ApplicationDeploymentPreviewFreshnessInput,
} from './application-deployment-preview-freshness.js'

const current = (): ApplicationDeploymentPreviewCurrentState => ({
  templateDigest: 'a'.repeat(64),
  catalogDigest: 'b'.repeat(64),
  inventoryDigest: 'c'.repeat(64),
  target: { serverId: 'server-1', node: 'pve-1', guestType: 'lxc', guestId: 204 },
  policyDigest: 'd'.repeat(64),
  parameterDigest: '1'.repeat(64),
})

const preview = (): ApplicationDeploymentPreviewFreshnessInput => ({
  generatedAt: '2026-12-22T12:00:00.000Z',
  expiresAt: '2026-12-22T12:05:00.000Z',
  templateDigest: 'a'.repeat(64),
  catalogDigest: 'b'.repeat(64),
  inventoryDigest: 'c'.repeat(64),
  target: { serverId: 'server-1', node: 'pve-1', guestType: 'lxc', guestId: 204 },
  policyDigest: 'd'.repeat(64),
  parameterDigest: '1'.repeat(64),
})

describe('application deployment preview freshness', () => {
  it('allows approval only while every digest and target still match', () => {
    const result = evaluateApplicationDeploymentPreviewFreshness(
      preview(), current(), new Date('2026-12-22T12:04:59.999Z'),
    )
    expect(result.status).toBe('fresh')
    expect(result.canApprove).toBe(true)
    expect(result.staleReasons).toEqual([])
  })

  it('invalidates independently when template, catalog, inventory or policy changes', () => {
    const changed = current()
    changed.templateDigest = 'e'.repeat(64)
    changed.catalogDigest = 'f'.repeat(64)
    changed.inventoryDigest = '1'.repeat(64)
    changed.policyDigest = '2'.repeat(64)
    const result = evaluateApplicationDeploymentPreviewFreshness(
      preview(), changed, new Date('2026-12-22T12:01:00.000Z'),
    )
    expect(result.canApprove).toBe(false)
    expect(result.staleReasons).toEqual([
      'template_changed', 'catalog_changed', 'inventory_changed', 'policy_changed',
    ])
  })

  it('invalidates when a runtime parameter or secret reference changes', () => {
    const changed = current()
    changed.parameterDigest = '2'.repeat(64)
    const result = evaluateApplicationDeploymentPreviewFreshness(preview(), changed, new Date('2026-12-22T12:01:00.000Z'))
    expect(result.canApprove).toBe(false)
    expect(result.staleReasons).toEqual(['parameters_changed'])
  })

  it('invalidates a changed target and an expired preview', () => {
    const changed = current()
    changed.target.guestId = 205
    const result = evaluateApplicationDeploymentPreviewFreshness(
      preview(), changed, new Date('2026-12-22T12:05:00.000Z'),
    )
    expect(result.canApprove).toBe(false)
    expect(result.staleReasons).toEqual(['target_changed', 'expired'])
  })

  it('rejects malformed or non-positive validity windows', () => {
    const value = preview()
    value.expiresAt = value.generatedAt
    expect(() => evaluateApplicationDeploymentPreviewFreshness(value, current())).toThrow('Invalid preview freshness window')
  })

  it('rejects an invalid clock value', () => {
    expect(() => evaluateApplicationDeploymentPreviewFreshness(preview(), current(), new Date(Number.NaN)))
      .toThrow('Invalid preview freshness timestamp')
  })
})
