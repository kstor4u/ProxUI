import { describe, expect, it, vi } from 'vitest'
import { collectNodeOverview, mapWithConcurrency, summarizeOverviewServer, type OverviewNode } from './overview.js'

describe('Proxmox multi-server overview helpers', () => {
  it('limits concurrent work and preserves the input order', async () => {
    let active = 0
    let maxActive = 0
    const results = await mapWithConcurrency([3, 1, 2, 0], 2, async (value) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return value * 2
    })

    expect(results).toEqual([6, 2, 4, 0])
    expect(maxActive).toBe(2)
  })

  it('aggregates complete node data with CPU weighted by core count', () => {
    const nodes: OverviewNode[] = [
      { node: 'pve-1', status: 'online', cpuUsage: 0.5, maxCpu: 8, memoryUsed: 4, memoryTotal: 16, qemuCount: 2, lxcCount: 1 },
      { node: 'pve-2', status: 'online', cpuUsage: 0.25, maxCpu: 4, memoryUsed: 2, memoryTotal: 8, qemuCount: 1, lxcCount: 3 },
    ]

    const summary = summarizeOverviewServer({ id: 'server-1', name: 'Lab', baseUrl: 'https://192.168.1.10:8006', nodes })
    expect(summary).toMatchObject({ status: 'online', nodeCount: 2, onlineNodeCount: 2, qemuCount: 3, lxcCount: 4, cpuCores: 12, memoryUsed: 6, memoryTotal: 24 })
    expect(summary.cpuUsagePercent).toBeCloseTo(41.6667, 4)
  })

  it('marks incomplete metrics and partial node failures instead of treating missing data as zero', () => {
    const nodes: OverviewNode[] = [
      { node: 'pve-1', status: 'online', cpuUsage: 0.5, maxCpu: 8, memoryUsed: 4, memoryTotal: 16, qemuCount: 2, lxcCount: 1 },
      { node: 'pve-2', status: 'unknown', maxCpu: 4, error: 'Historique indisponible.' },
    ]

    expect(summarizeOverviewServer({ id: 'server-1', name: 'Lab', baseUrl: 'https://192.168.1.10:8006', nodes }))
      .toMatchObject({ status: 'partial', nodeCount: 2, onlineNodeCount: 1, qemuCount: null, lxcCount: null, cpuUsagePercent: null, memoryUsed: null, memoryTotal: null })
  })

  it('reports an unreachable server without inventing resource totals', () => {
    expect(summarizeOverviewServer({
      id: 'server-1', name: 'Lab', baseUrl: 'https://192.168.1.10:8006', nodes: [], error: 'Connexion au serveur Proxmox impossible.',
    })).toMatchObject({ status: 'offline', nodeCount: 0, qemuCount: null, lxcCount: null, cpuUsagePercent: null, memoryUsed: null, memoryTotal: null })
  })

  it('keeps a reachable Proxmox server partial when all its nodes are offline', () => {
    const summary = summarizeOverviewServer({
      id: 'server-1', name: 'Lab', baseUrl: 'https://192.0.2.1:8006',
      nodes: [{ node: 'pve-1', status: 'offline', error: 'Nœud indisponible.' }],
    })

    expect(summary.status).toBe('partial')
    expect(summary.nodes[0]?.status).toBe('offline')
  })

  it('does not aggregate missing node CPU capacity as zero cores', () => {
    const summary = summarizeOverviewServer({
      id: 'server-1', name: 'Lab', baseUrl: 'https://192.0.2.1:8006',
      nodes: [{ node: 'pve-1', status: 'online', cpuUsage: 0.25, qemuCount: 0, lxcCount: 0 }],
    })

    expect(summary.cpuCores).toBeNull()
    expect(summary.cpuUsagePercent).toBeNull()
  })

  it('keeps healthy node metrics when one Proxmox node endpoint fails', async () => {
    const client = {
      getNodeStatus: async () => ({ cpu: 0.25, memory: { used: 2, total: 8 } }),
      getNodeQemu: async () => { throw new Error('simulated qemu inventory failure') },
      getNodeLxc: async () => [{ vmid: 101, status: 'running' }],
    }
    const nodes = await collectNodeOverview(client, [{ node: 'pve-1', status: 'online', maxcpu: 4 }])

    expect(nodes).toMatchObject([{
      node: 'pve-1', status: 'partial', cpuUsage: 0.25, maxCpu: 4,
      memoryUsed: 2, memoryTotal: 8, lxcCount: 1,
      error: 'Certaines métriques sont indisponibles.',
    }])
    expect(summarizeOverviewServer({ id: 'server-1', name: 'Lab', baseUrl: 'https://192.168.1.10:8006', nodes }))
      .toMatchObject({ status: 'partial', qemuCount: null, lxcCount: 1, cpuUsagePercent: 25, memoryUsed: 2, memoryTotal: 8 })
  })

  it('does not request metrics for malformed node names', async () => {
    const client = {
      getNodeStatus: vi.fn(async () => ({ cpu: 0.25, memory: { used: 2, total: 8 } })),
      getNodeQemu: vi.fn(async () => []),
      getNodeLxc: vi.fn(async () => []),
    }
    const nodes = await collectNodeOverview(client, [{ node: '../other', status: 'online' }])

    expect(client.getNodeStatus).not.toHaveBeenCalled()
    expect(nodes).toMatchObject([{ node: 'Nœud invalide', status: 'unknown' }])
  })

  it('marks malformed but successful metric responses as partial rather than offline', async () => {
    const client = {
      getNodeStatus: async () => ({ cpu: 1.5, memory: { used: 9, total: 8 } }),
      getNodeQemu: async () => [],
      getNodeLxc: async () => [],
    }
    const nodes = await collectNodeOverview(client, [{ node: 'pve-1', status: 'online' }])

    expect(nodes[0]).toMatchObject({ status: 'partial' })
    expect(nodes[0]?.cpuUsage).toBeUndefined()
    expect(nodes[0]?.memoryUsed).toBeUndefined()
    expect(nodes[0]?.memoryTotal).toBeUndefined()
    expect(nodes[0]?.error).toContain('CPU indisponible.')
    expect(nodes[0]?.error).toContain('Mémoire indisponible.')
  })

  it('does not call an upstream-online node offline when metric requests fail', async () => {
    const client = {
      getNodeStatus: async () => { throw new Error('denied') },
      getNodeQemu: async () => { throw new Error('denied') },
      getNodeLxc: async () => { throw new Error('denied') },
    }
    const nodes = await collectNodeOverview(client, [{ node: 'pve-1', status: 'online' }])

    expect(nodes).toMatchObject([{ node: 'pve-1', status: 'partial' }])
    expect(summarizeOverviewServer({ id: 'server-1', name: 'Lab', baseUrl: 'https://192.0.2.1:8006', nodes }))
      .toMatchObject({ status: 'partial', onlineNodeCount: 0 })
  })

  it('preserves an upstream-offline node while the reachable server remains partial', async () => {
    const client = {
      getNodeStatus: async () => { throw new Error('unreachable') },
      getNodeQemu: async () => { throw new Error('unreachable') },
      getNodeLxc: async () => { throw new Error('unreachable') },
    }
    const nodes = await collectNodeOverview(client, [{ node: 'pve-1', status: 'offline' }])

    expect(nodes).toMatchObject([{ node: 'pve-1', status: 'offline' }])
    expect(summarizeOverviewServer({ id: 'server-1', name: 'Lab', baseUrl: 'https://192.0.2.1:8006', nodes }))
      .toMatchObject({ status: 'partial', onlineNodeCount: 0 })
  })

  it.each([null, undefined, 'invalid', 42, []])('marks a fulfilled but non-object node status (%s) as partial', async (value) => {
    const client = {
      getNodeStatus: async () => value as never,
      getNodeQemu: async () => [],
      getNodeLxc: async () => [],
    }
    const nodes = await collectNodeOverview(client, [{ node: 'pve-1', status: 'online' }])

    expect(nodes[0]).toMatchObject({ status: 'partial', qemuCount: 0, lxcCount: 0 })
    expect(nodes[0]?.error).toContain('État du nœud invalide.')
  })

  it('rejects invalid concurrency limits', async () => {
    await expect(mapWithConcurrency([1], 0, async (value) => value)).rejects.toThrow('Concurrency')
  })
})
