import { describe, expect, it, vi } from 'vitest'
import { ProxmoxApiError, ProxmoxClient } from './client.js'
import { isValidIpv4Cidr, validateProxmoxBaseUrl } from './target.js'

const credentials = {
  baseUrl: 'https://192.168.1.10:8006',
  username: 'proxos@pve',
  tokenId: 'proxos-readonly',
  tokenSecret: 'secret-value',
}
const allowedCidrs = ['192.168.1.0/24']

describe('Proxmox target validation', () => {
  it('accepts only valid IPv4 CIDR configuration', () => {
    expect(isValidIpv4Cidr('192.168.1.0/24')).toBe(true)
    expect(isValidIpv4Cidr('192.168.1.1/33')).toBe(false)
    expect(isValidIpv4Cidr('example.test/24')).toBe(false)
  })

  it('accepts an explicitly allowed IPv4 address on port 8006', () => {
    expect(validateProxmoxBaseUrl(credentials.baseUrl, allowedCidrs)).toBe(credentials.baseUrl)
  })

  it.each([
    'https://127.0.0.1:8006',
    'https://169.254.169.254:8006',
    'https://pve.example.test:8006',
    'https://[::1]:8006',
    'https://192.168.1.10:8443',
    'http://192.168.1.10:8006',
  ])('rejects unsafe or non-allowlisted target %s', (url) => {
    expect(() => validateProxmoxBaseUrl(url, ['0.0.0.0/0'])).toThrow()
  })

  it('rejects addresses outside the configured subnet', () => {
    expect(() => validateProxmoxBaseUrl('https://192.168.2.10:8006', allowedCidrs)).toThrow('PROXMOX_ALLOWED_CIDRS')
  })

  it('rejects a target when no allowlist is configured', () => {
    expect(() => validateProxmoxBaseUrl(credentials.baseUrl, [])).toThrow('PROXMOX_ALLOWED_CIDRS')
  })

  it.each([
    'https://user@192.168.1.10:8006',
    'https://user:password@192.168.1.10:8006',
    'https://192.168.1.10:8006/api2/json',
    'https://192.168.1.10:8006/?token=secret',
    'https://192.168.1.10:8006/#fragment',
  ])('rejects Proxmox base URLs containing credentials or non-root URL components: %s', (url) => {
    expect(() => validateProxmoxBaseUrl(url, ['192.168.1.0/24'])).toThrow()
  })

  it.each([
    '0.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.1.1',
    '192.0.0.1',
    '192.0.2.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
  ])('rejects reserved or non-routable Proxmox IPv4 address %s even with a broad allowlist', (address) => {
    expect(() => validateProxmoxBaseUrl('https://' + address + ':8006', ['0.0.0.0/0'])).toThrow()
  })
  it('rejects a response that advertises a body above the configured limit', async () => {
    const oversizedResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(8 * 1024 * 1024 + 1) }),
      body: new ReadableStream<Uint8Array>({ start(controller) { controller.close() } }),
    } as Response
    const request = vi.fn<typeof fetch>().mockResolvedValue(oversizedResponse)
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getVersion()).rejects.toMatchObject({
      message: 'Réponse Proxmox trop volumineuse.',
    })
  })

  it('rejects a streamed response that exceeds the limit without relying on Content-Length', async () => {
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data":"'))
        controller.enqueue(new Uint8Array(8 * 1024 * 1024))
        controller.enqueue(new TextEncoder().encode('"}'))
        controller.close()
      },
    })
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(oversized))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getVersion()).rejects.toMatchObject({
      message: 'Réponse Proxmox trop volumineuse.',
    })
  })

  it('caps process-wide Proxmox request concurrency across clients', async () => {
    let active = 0
    let peak = 0
    const request = vi.fn<typeof fetch>().mockImplementation(async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 1))
      active -= 1
      return new Response(JSON.stringify({ data: { version: '8.3.0', release: '8.3', repoid: 'bounded' } }))
    })
    const clients = Array.from({ length: 64 }, () => new ProxmoxClient(credentials, request, 8_000, allowedCidrs))
    await Promise.all(clients.map((client) => client.getVersion()))
    expect(peak).toBe(32)
    expect(request).toHaveBeenCalledTimes(64)
  })



  it('starts the request timeout only after a queued request acquires a slot', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    let queuedSignalAbortedAtStart: boolean | undefined
    const request = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      calls += 1
      if (calls <= 32) {
        await gate
      } else {
        queuedSignalAbortedAtStart = init?.signal?.aborted
      }
      return new Response(JSON.stringify({ data: { version: '8.3.0', release: '8.3', repoid: 'queued' } }))
    })
    const activeClients = Array.from({ length: 32 }, () => new ProxmoxClient(credentials, request, 5, allowedCidrs))
    const activeRequests = activeClients.map((client) => client.getVersion())
    try {
      while (request.mock.calls.length < 32) {
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      const queuedClient = new ProxmoxClient(credentials, request, 5, allowedCidrs)
      const queuedRequest = queuedClient.getVersion()
      await new Promise((resolve) => setTimeout(resolve, 25))
      release()
      await Promise.all([...activeRequests, queuedRequest])
      expect(queuedSignalAbortedAtStart).toBe(false)
    } finally {
      release()
      await Promise.allSettled(activeRequests)
    }
  })

  it('releases a concurrency slot after a transport failure so queued requests can progress', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    const request = vi.fn<typeof fetch>().mockImplementation(async () => {
      calls += 1
      if (calls === 1) throw new Error('simulated upstream outage')
      await gate
      return new Response(JSON.stringify({ data: { version: '8.3.0', release: '8.3', repoid: 'recovered' } }))
    })
    const clients = Array.from({ length: 33 }, () => new ProxmoxClient(credentials, request, 8_000, allowedCidrs))
    const pending = clients.map((client) => client.getVersion())
    // Attach rejection handlers immediately: the simulated first request fails
    // before the remaining requests leave the semaphore queue.
    const settled = Promise.allSettled(pending)
    try {
      while (request.mock.calls.length < 32) await new Promise((resolve) => setTimeout(resolve, 0))
      while (request.mock.calls.length < 33) await new Promise((resolve) => setTimeout(resolve, 0))
      expect(request).toHaveBeenCalledTimes(33)
    } finally {
      release()
    }
    const results = await settled
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(32)
  })

  it('rejects excess queued requests with a sanitized overload error', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const request = vi.fn<typeof fetch>().mockImplementation(async () => {
      await gate
      return new Response(JSON.stringify({ data: { version: '8.3.0', release: '8.3', repoid: 'bounded' } }))
    })
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    const pending = Array.from({ length: 161 }, () => client.getVersion())
    release()
    const results = await Promise.allSettled(pending)
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toMatchObject({ status: 'rejected', reason: { name: 'ProxmoxApiError', status: 503 } })
    expect(request).toHaveBeenCalledTimes(160)
  })

})

describe('ProxmoxClient', () => {
  it('uses the Proxmox API token header and refuses redirects', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: { version: '8.3.0', release: '8.3', repoid: 'abc' } })),
    )
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getVersion()).resolves.toMatchObject({ version: '8.3.0' })
    expect(request).toHaveBeenCalledWith(
      'https://192.168.1.10:8006/api2/json/version',
      expect.objectContaining({
        method: 'GET',
        redirect: 'error',
        headers: expect.objectContaining({
          Authorization: 'PVEAPIToken=proxos@pve!proxos-readonly=secret-value',
        }),
      }),
    )
  })


  it('reads node status, guests, storage and historical RRD metrics from their API paths', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { cpu: 0.2, memory: { used: 512, total: 1024 } } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ vmid: 100, name: 'router', status: 'running' }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ vmid: 101, name: 'dns', status: 'running' }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ storage: 'local-lvm', type: 'lvmthin', used: 512, total: 2048, avail: 1536 }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ time: 1765800000, cpu: 0.2, memused: 512, memtotal: 1024, netin: 1048576, netout: 524288 }] })))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getNodeStatus('pve-1')).resolves.toMatchObject({ cpu: 0.2 })
    await expect(client.getNodeQemu('pve-1')).resolves.toHaveLength(1)
    await expect(client.getNodeLxc('pve-1')).resolves.toHaveLength(1)
    await expect(client.getNodeStorage('pve-1')).resolves.toMatchObject([{ storage: 'local-lvm', used: 512 }])
    await expect(client.getNodeRrdData('pve-1', 'hour')).resolves.toMatchObject([{ cpu: 0.2, netin: 1048576 }])
    expect(request.mock.calls.map(call => call[0])).toEqual([
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/status',
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/qemu',
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/lxc',
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/storage',
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/rrddata?timeframe=hour&cf=AVERAGE',
    ])
  })


  it('reads node network configuration through the read-only Proxmox API', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      data: [
        { iface: 'vmbr0', type: 'bridge', active: 1, autostart: 1, address: '192.168.1.10', bridge_ports: 'enp3s0' },
        { iface: 'vmbr1', type: 'bridge', active: 0, autostart: 0 },
      ],
    })))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getNodeNetwork('pve-1')).resolves.toMatchObject([
      { iface: 'vmbr0', type: 'bridge', address: '192.168.1.10' },
      { iface: 'vmbr1', active: 0 },
    ])
    expect(request).toHaveBeenCalledWith(
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/network',
      expect.objectContaining({ method: 'GET', redirect: 'error' }),
    )
  })

  it('rejects dot-segment node names before constructing Proxmox API paths', () => {
    const request = vi.fn<typeof fetch>()
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    expect(() => client.getNodeStatus('..')).toThrow('Identifiant de nœud')
    expect(() => client.getNodeQemu('.')).toThrow('Identifiant de nœud')
    expect(() => client.getNodeLxc('..')).toThrow('Identifiant de nœud')
    expect(() => client.getNodeStorage('..')).toThrow('Identifiant de nœud')
    expect(() => client.getNodeRrdData('..', 'hour')).toThrow('Identifiant de nœud')
    expect(() => client.getGuestRrdData('..', 'qemu', 100, 'hour')).toThrow('Identifiant de machine')
    expect(request).not.toHaveBeenCalled()
  })

  it('rejects invalid node names before reading network configuration', () => {
    const request = vi.fn<typeof fetch>()
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    expect(() => client.getNodeNetwork('bad/node')).toThrow('Identifiant de nœud')
    expect(request).not.toHaveBeenCalled()
  })

  it('reads QEMU and LXC guest configuration from their API paths', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { name: 'router', cores: 4, memory: 4096, net0: 'virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0' } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { hostname: 'dns', cores: 2, memory: 1024, rootfs: 'local-lvm:subvol-101-disk-0,size=8G' } })))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getGuestConfig('pve-1', 'qemu', 100)).resolves.toMatchObject({ name: 'router', cores: 4 })
    await expect(client.getGuestConfig('pve-1', 'lxc', 101)).resolves.toMatchObject({ hostname: 'dns', memory: 1024 })
    expect(request.mock.calls.map(call => call[0])).toEqual([
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/qemu/100/config',
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/lxc/101/config',
    ])
  })

  it('reads QEMU and LXC guest historical metrics using validated IDs', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ time: 1765800000, cpu: 0.1, memused: 256, memtotal: 512 }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ time: 1765800000, cpu: 0.3 }] })))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getGuestRrdData('pve-1', 'qemu', 100, 'hour')).resolves.toMatchObject([{ cpu: 0.1 }])
    await expect(client.getGuestRrdData('pve-1', 'lxc', 101, 'day')).resolves.toMatchObject([{ cpu: 0.3 }])
    expect(request.mock.calls.map(call => call[0])).toEqual([
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/qemu/100/rrddata?timeframe=hour&cf=AVERAGE',
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/lxc/101/rrddata?timeframe=day&cf=AVERAGE',
    ])
  })

  it('rejects unsupported node RRD timeframes before making a request', () => {
    const request = vi.fn<typeof fetch>()
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    expect(() => client.getNodeRrdData('pve-1', 'invalid' as 'hour')).toThrow('Période de métriques')
    expect(request).not.toHaveBeenCalled()
  })

  it('rejects unsupported guest RRD timeframes before making a request', () => {
    const request = vi.fn<typeof fetch>()
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    expect(() => client.getGuestRrdData('pve-1', 'qemu', 100, 'invalid' as 'hour')).toThrow('Période de métriques')
    expect(request).not.toHaveBeenCalled()
  })

  it('rejects unsupported guest types before building a historical metrics API path', () => {
    const request = vi.fn<typeof fetch>()
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    expect(() => client.getGuestRrdData('pve-1', '../version' as 'qemu', 100, 'hour')).toThrow('Identifiant de machine')
    expect(request).not.toHaveBeenCalled()
  })

  it.each([99, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid guest VMID %s', (vmid) => {
    const client = new ProxmoxClient(credentials, fetch, 8_000, allowedCidrs)
    expect(() => client.getGuestRrdData('pve-1', 'qemu', vmid, 'hour')).toThrow('Identifiant de machine')
  })

  it('only grows an existing supported disk using a positive Proxmox size increment', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await client.resizeGuestDisk('pve-1', 'qemu', 100, 'scsi0', { scsi0: 'local-lvm:vm-100-disk-0,size=32G' }, 5)
    expect(request).toHaveBeenCalledWith(
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/qemu/100/resize',
      expect.objectContaining({ method: 'PUT', body: 'disk=scsi0&size=%2B5G' }),
    )
    expect(() => client.resizeGuestDisk('pve-1', 'qemu', 100, 'ide2', { ide2: 'local:iso/test.iso,media=cdrom' }, 5)).toThrow('Disque existant')
    expect(() => client.resizeGuestDisk('pve-1', 'lxc', 101, 'mp0', { mp0: 'local:subvol-101-disk-0' }, 5)).toThrow('Disque existant')
    expect(() => client.resizeGuestDisk('pve-1', 'qemu', 100, 'scsi0', { scsi0: 'local-lvm:vm-100-disk-0,size=32G' }, 0)).toThrow('Disque existant')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('updates the selected network interface bridge, firewall and VLAN while preserving other options', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await client.updateGuestNetworkConfig('pve-1', 'qemu', 100, {
      net0: 'virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0,firewall=0,queues=4,tag=20',
      net1: 'e1000=AA:BB:CC:DD:EE:01,bridge=vmbr0,firewall=0,queues=2,tag=10',
    }, { interfaceName: 'net1', bridge: 'vmbr2', firewall: true, vlanTag: 30 })
    expect(request).toHaveBeenCalledWith(
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/qemu/100/config',
      expect.objectContaining({ method: 'PUT', body: 'net1=e1000%3DAA%3ABB%3ACC%3ADD%3AEE%3A01%2Cbridge%3Dvmbr2%2Cfirewall%3D1%2Cqueues%3D2%2Ctag%3D30' }),
    )
  })

  it('rejects invalid network settings and missing primary interfaces before making a request', () => {
    const request = vi.fn<typeof fetch>()
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    expect(() => client.updateGuestNetworkConfig('pve-1', 'qemu', 100, {}, { bridge: 'vmbr0', firewall: false })).toThrow('Interface réseau')
    expect(() => client.updateGuestNetworkConfig('pve-1', 'qemu', 100, { net0: 'virtio=AA:BB:CC:DD:EE:FF' }, { bridge: 'bad/bridge', firewall: false })).toThrow('Paramètres réseau')
    expect(() => client.updateGuestNetworkConfig('pve-1', 'qemu', 100, { net0: 'virtio=AA:BB:CC:DD:EE:FF' }, { interfaceName: 'net32', bridge: 'vmbr0', firewall: false })).toThrow('Paramètres réseau')
    expect(() => client.updateGuestNetworkConfig('pve-1', 'qemu', 100, { net0: 'virtio=AA:BB:CC:DD:EE:FF' }, { interfaceName: 'net1', bridge: 'vmbr0', firewall: false })).toThrow('Interface réseau')
    expect(request).not.toHaveBeenCalled()
  })

  it('runs only the supported graceful guest lifecycle actions', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: 'UPID:pve-1:00001234:00000001:00000001:qmstart:100:root@pam:' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: 'UPID:pve-1:00001234:00000001:00000002:vzshutdown:101:root@pam:' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: 'UPID:pve-1:00001234:00000001:00000003:qmreboot:100:root@pam:' })))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.runGuestAction('pve-1', 'qemu', 100, 'start')).resolves.toContain('UPID:')
    await expect(client.runGuestAction('pve-1', 'lxc', 101, 'shutdown')).resolves.toContain('UPID:')
    await expect(client.runGuestAction('pve-1', 'qemu', 100, 'reboot')).resolves.toContain('UPID:')
    expect(request.mock.calls.map(call => [call[0], (call[1] as RequestInit).method])).toEqual([
      ['https://192.168.1.10:8006/api2/json/nodes/pve-1/qemu/100/status/start', 'POST'],
      ['https://192.168.1.10:8006/api2/json/nodes/pve-1/lxc/101/status/shutdown', 'POST'],
      ['https://192.168.1.10:8006/api2/json/nodes/pve-1/qemu/100/status/reboot', 'POST'],
    ])
  })

  it('rejects invalid guest action identifiers before making a request', () => {
    const request = vi.fn<typeof fetch>()
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    expect(() => client.runGuestAction('bad/node', 'qemu', 100, 'start')).toThrow('Identifiant ou action')
    expect(() => client.runGuestAction('pve-1', 'qemu', 99, 'shutdown')).toThrow('Identifiant ou action')
    expect(request).not.toHaveBeenCalled()
  })


  it('reads Proxmox task status and bounded task logs', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { status: 'stopped', exitstatus: 'OK' } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ n: 0, t: 'Starting VM' }, { n: 1, t: 'TASK OK' }] })))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    const upid = 'UPID:pve-1:00001234:00000001:00000001:qmstart:100:root@pam:'
    await expect(client.getTaskStatus('pve-1', upid)).resolves.toMatchObject({ status: 'stopped', exitstatus: 'OK' })
    await expect(client.getTaskLog('pve-1', upid, 0, 100)).resolves.toHaveLength(2)
    expect(request.mock.calls.map(call => call[0])).toEqual([
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/tasks/' + encodeURIComponent(upid) + '/status',
      'https://192.168.1.10:8006/api2/json/nodes/pve-1/tasks/' + encodeURIComponent(upid) + '/log?start=0&limit=100',
    ])
  })

  it('rejects malformed task IDs and unsafe log pagination', () => {
    const client = new ProxmoxClient(credentials, fetch, 8_000, allowedCidrs)
    expect(() => client.getTaskStatus('pve-1', 'not-an-upid')).toThrow('Identifiant de tâche')
    expect(() => client.getTaskLog('pve-1', 'UPID:pve-1:abc', 0, 501)).toThrow('journal')
    expect(() => client.getTaskLog('bad/node', 'UPID:pve-1:abc')).toThrow('journal')
  })

  it('transforms authentication failures into explicit errors', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 }))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getNodes()).rejects.toThrow('Authentification refusée')
  })

  it('does not expose network details on connection failure', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error('private network detail'))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getNodes()).rejects.toThrow(ProxmoxApiError)
    await expect(client.getNodes()).rejects.not.toThrow('private network detail')
  })

  it.each(['bad\nvalue', 'bad\rvalue', 'bad;value'])('rejects unsafe credential characters', (tokenSecret) => {
    expect(() => new ProxmoxClient(
      { ...credentials, tokenSecret },
      fetch,
      8_000,
      allowedCidrs,
    )).toThrow('identifiants API Proxmox sont invalides')
  })
  it('fails closed on transient server errors without retrying a possibly mutating request', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('unavailable', { status: 503 }))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getVersion()).rejects.toMatchObject({ name: 'ProxmoxApiError', status: 503 })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('maps network disconnects to a sanitized connection error and never leaks transport details', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error('socket hang up at 192.168.1.10 with token-secret'))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getVersion()).rejects.toThrow('Connexion au serveur Proxmox impossible.')
    await expect(client.getVersion()).rejects.not.toThrow(/192\\.168|token-secret|socket hang up/)
  })

  it('rejects malformed JSON and missing data without retrying', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{not-json'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: { version: '8.4.0' } })))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.getVersion()).rejects.toThrow('Réponse JSON Proxmox invalide.')
    await expect(client.getVersion()).rejects.toThrow('La réponse Proxmox ne contient pas de données.')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('sanitizes transport failures for POST and PUT operations without retrying', async () => {
    const postFailure = vi.fn<typeof fetch>().mockRejectedValue(new Error('socket detail 192.168.1.10 token-secret'))
    const postClient = new ProxmoxClient(credentials, postFailure, 8_000, allowedCidrs)
    await expect(postClient.runGuestAction('pve-1', 'qemu', 100, 'start'))
      .rejects.toThrow('Connexion au serveur Proxmox impossible.')
    expect(postFailure).toHaveBeenCalledTimes(1)

    const putFailure = vi.fn<typeof fetch>().mockRejectedValue(new Error('socket detail 192.168.1.10 token-secret'))
    const putClient = new ProxmoxClient(credentials, putFailure, 8_000, allowedCidrs)
    await expect(putClient.updateGuestConfig('pve-1', 'qemu', 100, { cores: 2 }))
      .rejects.toThrow('Connexion au serveur Proxmox impossible.')
    expect(putFailure).toHaveBeenCalledTimes(1)
  })

  it('preserves the process-wide overload response for DELETE requests', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const request = vi.fn<typeof fetch>().mockImplementation(async () => {
      await gate
      return new Response(JSON.stringify({ data: { version: '8.3.0', release: '8.3', repoid: 'bounded' } }))
    })
    const clients = Array.from({ length: 160 }, () => new ProxmoxClient(credentials, request, 8_000, allowedCidrs))
    const pending = clients.map((client) => client.getVersion())
    const settled = Promise.allSettled(pending)
    try {
      while (request.mock.calls.length < 32) await new Promise((resolve) => setTimeout(resolve, 0))
      const deleteClient = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
      await expect(deleteClient.deleteGuestSnapshot('pve-1', 'qemu', 100, 'before-upgrade'))
        .rejects.toMatchObject({ status: 503 })
      expect(request).toHaveBeenCalledTimes(32)
    } finally {
      release()
    }
    const results = await settled
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true)
  })

  it('sanitizes DELETE transport failures without retrying', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error('socket detail 192.168.1.10 token-secret'))
    const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
    await expect(client.deleteGuestSnapshot('pve-1', 'qemu', 100, 'before-upgrade'))
      .rejects.toThrow('Connexion au serveur Proxmox impossible.')
    expect(request).toHaveBeenCalledTimes(1)
  })


  it('never retries any supported mutating API operation after an upstream 503', async () => {
    const operations: Array<{ name: string; run: (client: ProxmoxClient) => Promise<unknown>; method: string }> = [
      { name: 'guest lifecycle', run: (client) => client.runGuestAction('pve-1', 'qemu', 100, 'start'), method: 'POST' },
      { name: 'guest config update', run: (client) => client.updateGuestConfig('pve-1', 'qemu', 100, { cores: 2 }), method: 'PUT' },
      { name: 'disk resize', run: (client) => client.resizeGuestDisk('pve-1', 'qemu', 100, 'scsi0', { scsi0: 'local-lvm:vm-100-disk-0,size=32G' }, 5), method: 'PUT' },
      { name: 'network update', run: (client) => client.updateGuestNetworkConfig('pve-1', 'qemu', 100, { net0: 'virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0' }, { bridge: 'vmbr1', firewall: false }), method: 'PUT' },
      { name: 'snapshot create', run: (client) => client.createGuestSnapshot('pve-1', 'qemu', 100, 'before-change'), method: 'POST' },
      { name: 'snapshot rollback', run: (client) => client.rollbackGuestSnapshot('pve-1', 'qemu', 100, 'before-change'), method: 'POST' },
      { name: 'snapshot delete', run: (client) => client.deleteGuestSnapshot('pve-1', 'qemu', 100, 'before-change'), method: 'DELETE' },
      { name: 'backup create', run: (client) => client.createGuestBackup('pve-1', 'qemu', 100, 'backup-store'), method: 'POST' },
      { name: 'backup restore', run: (client) => client.restoreGuestBackup('pve-1', 'qemu', 'backup-store:backup/vzdump-qemu-101-2026_12_23-12_00_00.vma.zst', 102), method: 'POST' },
      { name: 'QEMU create', run: (client) => client.createQemu('pve-1', { vmid: 110, name: 'test-vm', cores: 2, memory: 2048, diskStorage: 'local-lvm', diskSizeGb: 32, bridge: 'vmbr0' }), method: 'POST' },
      { name: 'LXC create', run: (client) => client.createLxc('pve-1', { vmid: 111, hostname: 'test-ct', cores: 2, memory: 1024, template: 'local:vztmpl/debian-12-standard_12.0-1_amd64.tar.zst', rootfsStorage: 'local-lvm', diskSizeGb: 8, bridge: 'vmbr0' }), method: 'POST' },
    ]

    for (const operation of operations) {
      const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('unavailable', { status: 503 }))
      const client = new ProxmoxClient(credentials, request, 8_000, allowedCidrs)
      await expect(operation.run(client), operation.name).rejects.toMatchObject({ name: 'ProxmoxApiError', status: 503 })
      expect(request, operation.name).toHaveBeenCalledTimes(1)
      expect((request.mock.calls[0]?.[1] as RequestInit | undefined)?.method, operation.name).toBe(operation.method)
    }
  })

})
