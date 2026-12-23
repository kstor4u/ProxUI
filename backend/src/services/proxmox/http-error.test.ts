import { describe, expect, it } from 'vitest'
import { ProxmoxApiError } from './client.js'
import { isProxmoxOverload, proxmoxRouteErrorStatus } from './http-error.js'

describe('Proxmox HTTP error mapping', () => {
  it('preserves local overload responses as 503', () => {
    const error = new ProxmoxApiError('Trop de requêtes Proxmox simultanées.', 503)
    expect(proxmoxRouteErrorStatus(error)).toBe(503)
    expect(isProxmoxOverload(error)).toBe(true)
  })

  it.each([400, 401, 403, 404, 409, 422])('preserves safe client status %i', (status) => {
    expect(proxmoxRouteErrorStatus(Object.assign(new Error('request rejected'), { status }))).toBe(status)
  })

  it.each([undefined, 0, 399, 500, 502, 504, 600, '503'])('normalizes unsafe or upstream failure status %s to 502', (status) => {
    const error = status === undefined ? new Error('upstream failed') : Object.assign(new Error('upstream failed'), { status })
    expect(proxmoxRouteErrorStatus(error)).toBe(502)
    expect(isProxmoxOverload(error)).toBe(false)
  })
})
