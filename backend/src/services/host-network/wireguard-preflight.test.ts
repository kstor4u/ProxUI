import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { parseHostWireGuardPreflightResult, preflightHostWireGuardProfile } from './wireguard-preflight.js'

describe('host WireGuard preflight response validation', () => {
  it('refuses secret-bearing or non-object profiles before contacting the agent', async () => {
    await expect(preflightHostWireGuardProfile('/tmp/agent.sock', {
      interfaceName: 'wg0', PrivateKey: 'must-never-be-forwarded',
    })).rejects.toThrow('invalid-preflight-request')
    await expect(preflightHostWireGuardProfile('/tmp/agent.sock', {
      interfaceName: 'wg0', addresses: ['10.8.0.2/32'],
      peerPublicKey: Buffer.alloc(32, 7).toString('base64'),
      endpoint: { host: 'vpn.example.net', port: 51820, privateKey: 'nested-secret' },
      allowedIps: ['10.8.0.0/24'],
    })).rejects.toThrow('invalid-preflight-request')
    await expect(preflightHostWireGuardProfile('/tmp/agent.sock', null))
      .rejects.toThrow('invalid-preflight-request')
  })

  it('sends only the strict WG-1 candidate to the host-agent Unix socket', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'proxui-wireguard-preflight-'))
    const socketPath = join(directory, `agent-${randomUUID()}.sock`)
    let received: unknown
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', chunk => chunks.push(Buffer.from(chunk)))
      request.on('end', () => {
        received = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ success: true, data: received }))
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => { server.off('error', reject); resolve() })
    })
    const profile = {
      interfaceName: 'wg0', addresses: ['10.8.0.2/32'],
      peerPublicKey: Buffer.alloc(32, 7).toString('base64'),
      endpoint: { host: 'vpn.example.net', port: 51820 },
      allowedIps: ['10.8.0.0/24'],
    }
    try {
      await expect(preflightHostWireGuardProfile(socketPath, profile)).resolves.toEqual({ success: true })
      expect(received).toEqual(profile)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('accepts a successful secret-free host result and exposes only its status', () => {
    expect(parseHostWireGuardPreflightResult({
      success: true,
      data: {
        interfaceName: 'wg0',
        addresses: ['10.8.0.2/32'],
        peerPublicKey: Buffer.alloc(32, 7).toString('base64'),
        endpoint: { host: 'vpn.example.net', port: 51820 },
        allowedIps: ['10.8.0.0/24'],
      },
    })).toEqual({ success: true })
  })

  it('accepts bounded validation errors without echoing profile values', () => {
    expect(parseHostWireGuardPreflightResult({
      success: false,
      errors: [{ field: 'allowedIps.0', code: 'management-route-overlap' }],
    })).toEqual({
      success: false,
      errors: [{ field: 'allowedIps.0', code: 'management-route-overlap' }],
    })
  })

  it.each([
    null,
    [],
    { success: true },
    { success: false, errors: [] },
    { success: false, errors: new Array(65).fill({ field: 'profile', code: 'invalid-value' }) },
    { success: false, errors: [{ field: 'profile', code: 'private key leaked' }] },
    { success: false, errors: [{ field: 'private key leaked', code: 'invalid-value' }] },
    { success: true, data: {}, secret: 'unexpected' },
  ])('rejects malformed or unexpected host responses', value => {
    expect(parseHostWireGuardPreflightResult(value)).toBeNull()
  })
})
