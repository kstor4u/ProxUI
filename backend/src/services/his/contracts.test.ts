import { describe, expect, it } from 'vitest'
import { buildHisOperationIntent, hisJobRequestSchema, hisOperationIntentInputSchema } from './contracts.js'

const baseRequest = {
  requestId: '4a7b6f0e-38a5-4e16-a4d1-1b9f1a4d5c20',
  serviceId: 'swag',
  operation: 'reconfigure',
}
const baseIntent = {
  schemaVersion: 1 as const,
  intentId: '4a7b6f0e-38a5-4e16-a4d1-1b9f1a4d5c20',
  serviceId: 'swag' as const,
  operation: 'reconfigure' as const,
  target: { serverId: 'server-1', guestType: 'ct' as const, guestId: 101, instanceId: 'swag:main' },
  parameters: {},
}

describe('HIS job request contract', () => {
  it('accepts a known non-destructive request', () => {
    expect(hisJobRequestSchema.safeParse(baseRequest).success).toBe(true)
  })
  it('rejects unknown services and operations', () => {
    expect(hisJobRequestSchema.safeParse({ ...baseRequest, serviceId: 'unknown' }).success).toBe(false)
    expect(hisJobRequestSchema.safeParse({ ...baseRequest, operation: 'shell' }).success).toBe(false)
  })
  it('rejects arbitrary parameters and extra properties', () => {
    expect(hisJobRequestSchema.safeParse({ ...baseRequest, parameters: { command: 'id' } }).success).toBe(false)
    expect(hisJobRequestSchema.safeParse({ ...baseRequest, command: 'id' }).success).toBe(false)
  })
  it('requires explicit confirmation for destructive operations', () => {
    expect(hisJobRequestSchema.safeParse({ ...baseRequest, operation: 'remove' }).success).toBe(false)
    expect(hisJobRequestSchema.safeParse({ ...baseRequest, operation: 'remove', confirmDestructive: true }).success).toBe(true)
  })
  it('requires confirmation for cleanup mode', () => {
    expect(hisJobRequestSchema.safeParse({ ...baseRequest, mode: 'cleanup' }).success).toBe(false)
    expect(hisJobRequestSchema.safeParse({ ...baseRequest, mode: 'cleanup', confirmDestructive: true }).success).toBe(true)
  })
})

describe('declarative HIS operation intents', () => {
  it('accepts only a strict, typed intent and exact target identity', () => {
    expect(hisOperationIntentInputSchema.safeParse(baseIntent).success).toBe(true)
    expect(hisOperationIntentInputSchema.safeParse({ ...baseIntent, command: 'id' }).success).toBe(false)
    expect(hisOperationIntentInputSchema.safeParse({ ...baseIntent, target: { ...baseIntent.target, guestId: 1 } }).success).toBe(false)
    expect(hisOperationIntentInputSchema.safeParse({ ...baseIntent, parameters: { shell: 'id' } }).success).toBe(false)
  })
  it('derives risk, preconditions, effects and approval on the server', () => {
    const intent = buildHisOperationIntent(baseIntent)
    expect(intent.risk).toBe('high')
    expect(intent.preconditions).toContain('target-owned')
    expect(intent.preconditions).toContain('runtime-instance-unambiguous')
    expect(intent.effects).toEqual(['guest-modify', 'service-reconfigure'])
    expect(intent.approval).toEqual({ required: true, secondConfirmation: false })
  })
  it('requires backup review and a second confirmation for removal', () => {
    const intent = buildHisOperationIntent({ ...baseIntent, operation: 'remove' })
    expect(intent.risk).toBe('destructive')
    expect(intent.preconditions).toContain('backup-reviewed')
    expect(intent.effects).toContain('data-delete')
    expect(intent.approval.secondConfirmation).toBe(true)
  })
  it('does not model embedded installation as guest creation', () => {
    const embedded = buildHisOperationIntent({ ...baseIntent, serviceId: 'crowdsec', operation: 'install', target: { ...baseIntent.target, instanceId: 'crowdsec:swag' } })
    expect(embedded.effects).toEqual(['service-install'])
    expect(embedded.effects).not.toContain('guest-create')
  })
  it('does not advertise unsupported update operations as available', () => {
    expect(() => buildHisOperationIntent({ ...baseIntent, operation: 'update' })).toThrow(/non déclarée/)
  })
  it('rejects status as an orchestration intent', () => {
    expect(hisOperationIntentInputSchema.safeParse({ ...baseIntent, operation: 'status' }).success).toBe(false)
  })
})
