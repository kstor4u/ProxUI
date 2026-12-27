import { describe, expect, it, vi } from 'vitest'
import { requireAdmin } from '../middleware/require-admin.js'
import { hostNetworkRouter, hostNetworkStatusLimiter, hostWifiScanLimiter } from './host-network.js'

vi.mock('../config/env.js', () => ({ env: { HOST_NETWORK_SOCKET_PATH: '' } }))

describe('host network status route', () => {
  it('registers the status endpoint behind the persisted administrator guard', () => {
    const routeLayer = hostNetworkRouter.stack.find((layer) => layer.route?.path === '/status')
    expect(routeLayer?.route?.stack).toHaveLength(3)
    expect(routeLayer?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(routeLayer?.route?.stack[1]?.handle).toBe(hostNetworkStatusLimiter)
  })

  it('registers protected routes behind administrator authorization and the status rate limit', () => {
    const routeLayer = hostNetworkRouter.stack.find((layer) => layer.route?.path === '/routes')
    expect(routeLayer?.route?.stack).toHaveLength(3)
    expect(routeLayer?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(routeLayer?.route?.stack[1]?.handle).toBe(hostNetworkStatusLimiter)
  })

  it('registers WireGuard live preflight behind administrator authorization and the status rate limit', () => {
    const routeLayer = hostNetworkRouter.stack.find((layer) => layer.route?.path === '/wireguard/preflight')
    expect(routeLayer?.route?.methods.post).toBe(true)
    expect(routeLayer?.route?.stack).toHaveLength(3)
    expect(routeLayer?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(routeLayer?.route?.stack[1]?.handle).toBe(hostNetworkStatusLimiter)
  })

  it('registers VPN status behind administrator authorization and the status rate limit', () => {
    const routeLayer = hostNetworkRouter.stack.find((layer) => layer.route?.path === '/vpn/status')
    expect(routeLayer?.route?.stack).toHaveLength(3)
    expect(routeLayer?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(routeLayer?.route?.stack[1]?.handle).toBe(hostNetworkStatusLimiter)
  })

  it('registers Wi-Fi scanning behind administrator authorization and its own rate limit', () => {
    const routeLayer = hostNetworkRouter.stack.find((layer) => layer.route?.path === '/wifi/scan')
    expect(routeLayer?.route?.stack).toHaveLength(3)
    expect(routeLayer?.route?.stack[0]?.handle).toBe(requireAdmin)
    expect(routeLayer?.route?.stack[1]?.handle).toBe(hostWifiScanLimiter)
  })
})
