export interface OverviewNode {
  node: string
  status: 'online' | 'offline' | 'partial' | 'unknown'
  cpuUsage?: number
  maxCpu?: number
  memoryUsed?: number
  memoryTotal?: number
  qemuCount?: number
  lxcCount?: number
  error?: string
}

export interface OverviewServer {
  id: string
  name: string
  baseUrl: string
  status: 'online' | 'offline' | 'partial'
  nodes: OverviewNode[]
  nodeCount: number
  onlineNodeCount: number
  qemuCount: number | null
  lxcCount: number | null
  cpuCores: number | null
  cpuUsagePercent: number | null
  memoryUsed: number | null
  memoryTotal: number | null
  error?: string
}

export async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  worker: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new RangeError('Concurrency must be a positive integer.')
  }

  const results = new Array<R>(values.length)
  let nextIndex = 0
  const workerCount = Math.min(concurrency, values.length)
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex++
      if (index >= values.length) return
      results[index] = await worker(values[index]!, index)
    }
  }))
  return results
}

export async function collectNodeOverview(
  client: Pick<ProxmoxClient, 'getNodeStatus' | 'getNodeQemu' | 'getNodeLxc'>,
  proxmoxNodes: ProxmoxNode[],
  concurrency = 4,
): Promise<OverviewNode[]> {
  const validNodes = proxmoxNodes.filter((node) =>
    node && typeof node.node === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(node.node),
  )
  const invalidNodeCount = proxmoxNodes.length - validNodes.length
  const nodes = await mapWithConcurrency(validNodes, concurrency, async (node): Promise<OverviewNode> => {
    const [detailsResult, qemuResult, lxcResult] = await Promise.allSettled([
      client.getNodeStatus(node.node),
      client.getNodeQemu(node.node),
      client.getNodeLxc(node.node),
    ])
    const failedRequests = [detailsResult, qemuResult, lxcResult]
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    const messages = failedRequests
      .map((result) => result.reason instanceof ProxmoxApiError ? result.reason.message : 'Certaines métriques sont indisponibles.')
    const details = detailsResult.status === 'fulfilled' && detailsResult.value && typeof detailsResult.value === 'object' && !Array.isArray(detailsResult.value)
      ? detailsResult.value
      : undefined
    if (detailsResult.status === 'fulfilled' && details === undefined) messages.push('État du nœud invalide.')
    const qemuCount = qemuResult.status === 'fulfilled' && Array.isArray(qemuResult.value)
      ? qemuResult.value.length
      : undefined
    const lxcCount = lxcResult.status === 'fulfilled' && Array.isArray(lxcResult.value)
      ? lxcResult.value.length
      : undefined
    if (qemuResult.status === 'fulfilled' && qemuCount === undefined) messages.push('Inventaire QEMU invalide.')
    if (lxcResult.status === 'fulfilled' && lxcCount === undefined) messages.push('Inventaire LXC invalide.')
    const memory = details?.memory
    const memoryPairValid = typeof memory?.used === 'number' && Number.isFinite(memory.used) && memory.used >= 0 &&
      typeof memory.total === 'number' && Number.isFinite(memory.total) && memory.total > 0 && memory.used <= memory.total
    const memoryUsed = memoryPairValid ? memory!.used : undefined
    const memoryTotal = memoryPairValid ? memory!.total : undefined
    if (details && !memoryPairValid) messages.push('Mémoire indisponible.')
    const cpuUsage = typeof details?.cpu === 'number' && Number.isFinite(details.cpu) && details.cpu >= 0 && details.cpu <= 1
      ? details.cpu
      : undefined
    if (details && cpuUsage === undefined) messages.push('CPU indisponible.')
    const status: OverviewNode['status'] = node.status === 'offline'
      ? 'offline'
      : messages.length > 0
        ? 'partial'
        : node.status === 'online' ? 'online' : 'unknown'

    return {
      node: node.node,
      status,
      ...(cpuUsage !== undefined ? { cpuUsage } : {}),
      ...(typeof node.maxcpu === 'number' && Number.isSafeInteger(node.maxcpu) && node.maxcpu > 0 ? { maxCpu: node.maxcpu } : {}),
      ...(memoryUsed !== undefined ? { memoryUsed } : {}),
      ...(memoryTotal !== undefined ? { memoryTotal } : {}),
      ...(qemuCount !== undefined ? { qemuCount } : {}),
      ...(lxcCount !== undefined ? { lxcCount } : {}),
      ...(messages.length ? { error: [...new Set(messages)].join(' ') } : {}),
    }
  })

  if (invalidNodeCount > 0) {
    nodes.push({ node: 'Nœud invalide', status: 'unknown', error: 'Proxmox a renvoyé un identifiant de nœud invalide.' })
  }
  return nodes
}

export function summarizeOverviewServer(input: {
  id: string
  name: string
  baseUrl: string
  nodes: OverviewNode[]
  error?: string
}): OverviewServer {
  const nodes = input.nodes
  const qemuCounts = nodes.map((node) => node.qemuCount)
  const lxcCounts = nodes.map((node) => node.lxcCount)
  const memoryNodes = nodes.filter((node) =>
    typeof node.memoryUsed === 'number' && Number.isFinite(node.memoryUsed) &&
    typeof node.memoryTotal === 'number' && Number.isFinite(node.memoryTotal) && node.memoryTotal > 0,
  )
  const cpuNodes = nodes.filter((node) =>
    typeof node.cpuUsage === 'number' && Number.isFinite(node.cpuUsage) &&
    typeof node.maxCpu === 'number' && Number.isSafeInteger(node.maxCpu) && node.maxCpu > 0,
  )
  const cpuCoreNodes = nodes.filter((node) =>
    typeof node.maxCpu === 'number' && Number.isSafeInteger(node.maxCpu) && node.maxCpu > 0,
  )
  const failedNodes = nodes.filter((node) => node.error)
  const status: OverviewServer['status'] = input.error
    ? 'offline'
    : nodes.length === 0 || failedNodes.length === 0 && nodes.every((node) => node.status === 'online')
      ? 'online'
      : 'partial'
  const memoryComplete = memoryNodes.length === nodes.length && nodes.length > 0
  const cpuComplete = cpuNodes.length === nodes.length && nodes.length > 0

  return {
    id: input.id,
    name: input.name,
    baseUrl: input.baseUrl,
    status,
    nodes,
    nodeCount: nodes.length,
    onlineNodeCount: nodes.filter((node) => node.status === 'online').length,
    qemuCount: !input.error && qemuCounts.every((count) => typeof count === 'number') ? qemuCounts.reduce<number>((total, count) => total + count!, 0) : null,
    lxcCount: !input.error && lxcCounts.every((count) => typeof count === 'number') ? lxcCounts.reduce<number>((total, count) => total + count!, 0) : null,
    cpuCores: nodes.length > 0 && cpuCoreNodes.length === nodes.length
      ? cpuCoreNodes.reduce((total, node) => total + node.maxCpu!, 0)
      : null,
    cpuUsagePercent: cpuComplete
      ? cpuNodes.reduce((total, node) => total + node.cpuUsage! * node.maxCpu!, 0) /
        cpuNodes.reduce((total, node) => total + node.maxCpu!, 0) * 100
      : null,
    memoryUsed: memoryComplete ? memoryNodes.reduce((total, node) => total + node.memoryUsed!, 0) : null,
    memoryTotal: memoryComplete ? memoryNodes.reduce((total, node) => total + node.memoryTotal!, 0) : null,
    ...(input.error ? { error: input.error } : {}),
  }
}
import { ProxmoxApiError, type ProxmoxClient, type ProxmoxNode } from './client.js'

