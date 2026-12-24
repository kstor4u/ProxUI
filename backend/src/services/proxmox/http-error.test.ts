import { describe, expect, it } from 'vitest'
import { ProxmoxApiError } from './client.js'
import { collectOptionalProxmoxData, isProxmoxOverload, proxmoxRouteErrorStatus } from './http-error.js'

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
  it('keeps optional Proxmox telemetry best-effort for ordinary failures', async () => {
    await expect(collectOptionalProxmoxData(Promise.reject(new ProxmoxApiError('Historique indisponible.')), [], 'Historique temporairement indisponible.'))
      .resolves.toEqual({ data: [], error: 'Historique indisponible.' })
  })

  it('does not hide process-wide overload behind optional telemetry fallback', async () => {
    const overload = new ProxmoxApiError('Trop de requêtes Proxmox simultanées.', 503)
    await expect(collectOptionalProxmoxData(Promise.reject(overload), [], 'Historique temporairement indisponible.'))
      .rejects.toBe(overload)
  })

})
