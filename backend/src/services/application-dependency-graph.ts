import { resolveApplicationDependencies, type ApplicationDependencyNode } from './application-dependencies.js'
type ApplicationDependencyResolution = ReturnType<typeof resolveApplicationDependencies>

export type ApplicationDependencyGraph = {
  nodes: string[]
  edges: Array<{ from: string; to: string }>
  truncated: boolean
}

const MAX_GRAPH_NODES = 1_000
const MAX_GRAPH_EDGES = 5_000

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Build a bounded, deterministic adjacency graph from a successfully resolved catalog snapshot. */
export function buildApplicationDependencyGraph(
  resolution: ApplicationDependencyResolution,
  catalog: ApplicationDependencyNode[],
): ApplicationDependencyGraph {
  if (resolution.status !== 'resolved') return { nodes: [], edges: [], truncated: false }

  const nodes = resolution.order.slice(0, MAX_GRAPH_NODES)
  const nodeSet = new Set(nodes)
  const definitions = new Map(catalog.map((entry) => [`${entry.appId}@${entry.version}`, entry]))
  const edgeKeys = new Set<string>()
  const edges: Array<{ from: string; to: string }> = []

  for (const node of nodes) {
    const definition = definitions.get(node)
    const dependencies = [...(definition?.dependencies ?? [])]
      .sort((left, right) => compareText(left.appId, right.appId) || compareText(left.versionConstraint, right.versionConstraint))
    for (const dependency of dependencies) {
      const version = resolution.selected[dependency.appId]
      if (!version) continue
      const target = `${dependency.appId}@${version}`
      if (!nodeSet.has(target)) continue
      const key = `${node}\u0000${target}`
      if (edgeKeys.has(key)) continue
      edgeKeys.add(key)
      edges.push({ from: node, to: target })
    }
  }

  return {
    nodes,
    edges: edges.slice(0, MAX_GRAPH_EDGES),
    truncated: edges.length > MAX_GRAPH_EDGES || resolution.order.length > MAX_GRAPH_NODES,
  }
}
