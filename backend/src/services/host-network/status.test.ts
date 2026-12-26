import { describe, expect, it } from 'vitest'
import { getHostNetworkStatus, getHostWifiScan, parseHostNetworkStatus } from './status.js'

const validStatus = {
  apiVersion: 1,
  available: true,
  partial: false,
  observedAt: '2026-01-01T00:00:00.000Z',
  networkManager: { version: '1.46.0', state: 'connected-global', connectivity: 'full' },
  interfaces: [{ name: 'wlan0', kind: 'wifi', state: 'activated', addresses: ['192.0.2.10'] }],
}

describe('host network status boundary', () => {
  it('accepts a bounded, sanitized agent status', () => {
    expect(parseHostNetworkStatus(validStatus)).toEqual(validStatus)
  })

  it.each([
    { ...validStatus, secret: 'private' },
    { ...validStatus, interfaces: [{ name: '../../etc/passwd', kind: 'wifi', state: 'activated', addresses: [] }] },
    { ...validStatus, interfaces: [{ name: 'wlan0', kind: 'wifi', state: 'activated', addresses: ['not-an-ip'] }] },
    { ...validStatus, networkManager: undefined },
    { ...validStatus, interfaces: new Array(129).fill(validStatus.interfaces[0]) },
  ])('rejects invalid agent status payloads', (value) => {
    expect(parseHostNetworkStatus(value)).toBeNull()
  })

  it('rejects invalid Wi-Fi interface names before contacting the agent', async () => {
    await expect(getHostWifiScan('/run/proxos/agent.sock', '../../etc/passwd')).rejects.toThrow('invalid-interface')
    await expect(getHostWifiScan('', 'wlan0')).rejects.toThrow('agent-not-configured')
  })

  it('keeps the feature disabled when the socket is not configured', async () => {
    await expect(getHostNetworkStatus('')).resolves.toMatchObject({ available: false, reason: 'agent-not-configured', interfaces: [] })
  })

  it('returns a generic unavailable state for an unreachable socket', async () => {
    await expect(getHostNetworkStatus('\\\\.\\pipe\\proxos-missing-agent')).resolves.toMatchObject({ available: false, reason: 'agent-unavailable', interfaces: [] })
  })
})
