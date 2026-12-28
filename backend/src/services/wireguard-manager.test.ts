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

  it('revokes a peer when its newly generated client secret is malformed', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('[Interface]\\nPrivateKey = invalid\\n[Peer]\\nPublicKey = invalid', { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(createWireGuardPeer({ name: 'phone', profile: 'lan' }))
      .rejects.toThrow('WireGuard manager unavailable')
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetch).mock.calls[1][0]).toContain('/v1/peers/phone')
    expect(vi.mocked(fetch).mock.calls[1][1]?.method).toBe('DELETE')
  })

  it('rejects chunked re-exported configurations that exceed the limit', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(17_000)))
        controller.close()
      },
    })
    vi.mocked(fetch).mockResolvedValueOnce(new Response(stream, { status: 200 }))
    await expect(getWireGuardPeerConfig('phone')).rejects.toThrow('WireGuard manager unavailable')
  })

  it('accepts a structurally valid re-exported WireGuard configuration', async () => {
    const key = Buffer.alloc(32, 7).toString('base64')
    const config = [
      '[Interface]',
      'PrivateKey = ' + key,
      'Address = 10.10.10.2/32',
      '[Peer]',
      'PublicKey = ' + key,
      'AllowedIPs = 10.10.10.0/24',
    ].join('\\n')
    vi.mocked(fetch).mockResolvedValueOnce(new Response(config, { status: 200 }))
    await expect(getWireGuardPeerConfig('phone')).resolves.toContain('[Interface]')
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
