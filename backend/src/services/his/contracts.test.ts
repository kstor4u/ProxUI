import { describe, expect, it } from 'vitest'
import { hisJobRequestSchema } from './contracts.js'

const baseRequest = {
  requestId: '4a7b6f0e-38a5-4e16-a4d1-1b9f1a4d5c20',
  serviceId: 'swag',
  operation: 'reconfigure',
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
    expect(hisJobRequestSchema.safeParse({
      ...baseRequest,
      parameters: { command: 'id' },
    }).success).toBe(false)
    expect(hisJobRequestSchema.safeParse({
      ...baseRequest,
      command: 'id',
    }).success).toBe(false)
  })

  it('requires explicit confirmation for destructive operations', () => {
    expect(hisJobRequestSchema.safeParse({
      ...baseRequest,
      operation: 'remove',
    }).success).toBe(false)
    expect(hisJobRequestSchema.safeParse({
      ...baseRequest,
      operation: 'remove',
      confirmDestructive: true,
    }).success).toBe(true)
  })

  it('requires confirmation for cleanup mode', () => {
    expect(hisJobRequestSchema.safeParse({
      ...baseRequest,
      mode: 'cleanup',
    }).success).toBe(false)
    expect(hisJobRequestSchema.safeParse({
      ...baseRequest,
      mode: 'cleanup',
      confirmDestructive: true,
    }).success).toBe(true)
  })
})
