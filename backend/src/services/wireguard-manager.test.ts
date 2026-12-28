import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../config/env.js', () => ({
  env: {
    WG_MANAGER_URL: 'https://wireguard.internal:8765',
    WG_MANAGER_TOKEN: 'a'.repeat(64),
  },
}))

import { createWireGuardPeer, getWireGuardPeerConfig, getWireGuardPeerQr, listWireGuardPeers } from './wireguard-manager.js'

describe('WireGuard manager response validation', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  it('accepts a bounded, structurally valid peer list', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      peers: [{ name: 'phone', profile: 'lan', address: '10.10.10.2', exit: 'direct' }],
    }), { status: 200 }))
    await expect(listWireGuardPeers()).resolves.toEqual([
      { name: 'phone', profile: 'lan', address: '10.10.10.2', exit: 'direct' },
    ])
  })

  it('rejects a manager response declaring a body larger than the allowed limit', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('x'.repeat(70_000), {
      status: 200,
      headers: { 'Content-Length': '70000' },
    }))
    await expect(listWireGuardPeers()).rejects.toThrow('WireGuard manager unavailable')
  })

  it('rejects oversized client configurations before returning private-key material', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('x'.repeat(17_000), {
      status: 200,
      headers: { 'Content-Length': '17000' },
    }))
    await expect(createWireGuardPeer({ name: 'phone', profile: 'lan' }))
      .rejects.toThrow('WireGuard manager unavailable')
  })

  it('rejects oversized re-exported configurations and QR images', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('x'.repeat(17_000), {
        status: 200,
        headers: { 'Content-Length': '17000' },
      }))
      .mockResolvedValueOnce(new Response(new Uint8Array(300_000), {
        status: 200,
        headers: { 'Content-Length': '300000' },
      }))
    await expect(getWireGuardPeerConfig('phone')).rejects.toThrow('WireGuard manager unavailable')
    await expect(getWireGuardPeerQr('phone')).rejects.toThrow('WireGuard manager unavailable')
  })
})
