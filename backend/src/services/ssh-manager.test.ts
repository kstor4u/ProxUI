import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../config/env.js', () => ({
  env: {
    SSH_MANAGER_URL: 'https://ssh.internal:8766',
    SSH_MANAGER_TOKEN: 'b'.repeat(64),
  },
}))

import { listSshDevices } from './ssh-manager.js'

describe('SSH manager response validation', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  it('accepts a bounded device list', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      devices: [{
        id: 'laptop',
        label: 'Laptop',
        fingerprint: 'SHA256:abcdefghijklmnop',
        createdAt: '2026-12-28T10:00:00.000Z',
      }],
    }), { status: 200 }))
    await expect(listSshDevices()).resolves.toHaveLength(1)
  })

  it('rejects oversized chunked responses without a Content-Length header', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(70_000)))
        controller.close()
      },
    })
    vi.mocked(fetch).mockResolvedValueOnce(new Response(stream, { status: 200 }))
    await expect(listSshDevices()).rejects.toThrow('SSH manager unavailable')
  })

  it('rejects oversized manager responses', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('x'.repeat(70_000), {
      status: 200,
      headers: { 'Content-Length': '70000' },
    }))
    await expect(listSshDevices()).rejects.toThrow('SSH manager unavailable')
  })
})
