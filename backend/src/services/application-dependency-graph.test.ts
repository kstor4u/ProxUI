import { describe, expect, it } from 'vitest'
import { buildApplicationDependencyGraph } from './application-dependency-graph.js'
import { resolveApplicationDependencies, type ApplicationDependencyNode } from './application-dependencies.js'

describe('application dependency graph', () => {
  it('builds deterministic root-to-dependency edges in resolved order', () => {
    const catalog: ApplicationDependencyNode[] = [
      { appId: 'paperless', version: '2.0.0', dependencies: [
        { appId: 'redis', versionConstraint: '*' },
        { appId: 'postgresql', versionConstraint: '^16.0.0' },
      ] },
      { appId: 'postgresql', version: '16.2.0', dependencies: [] },
      { appId: 'redis', version: '7.2.0', dependencies: [] },
    ]
    const resolution = {
      status: 'resolved' as const,
      order: ['postgresql@16.2.0', 'redis@7.2.0', 'paperless@2.0.0'],
      selected: { paperless: '2.0.0', postgresql: '16.2.0', redis: '7.2.0' },
      issue: undefined,
    }
    const graph = buildApplicationDependencyGraph(resolution, catalog)
    expect(graph).toEqual({
      nodes: ['postgresql@16.2.0', 'redis@7.2.0', 'paperless@2.0.0'],
      edges: [
        { from: 'paperless@2.0.0', to: 'postgresql@16.2.0' },
        { from: 'paperless@2.0.0', to: 'redis@7.2.0' },
      ],
      truncated: false,
    })
  })

  it('returns an empty graph for unresolved dependencies', () => {
    const catalog: ApplicationDependencyNode[] = [
      { appId: 'cycle-a', version: '1.0.0', dependencies: [{ appId: 'cycle-b', versionConstraint: '*' }] },
      { appId: 'cycle-b', version: '1.0.0', dependencies: [{ appId: 'cycle-a', versionConstraint: '*' }] },
    ]
    const resolution = resolveApplicationDependencies({ catalog, root: { appId: 'cycle-a', version: '1.0.0' } })
    expect(buildApplicationDependencyGraph(resolution, catalog)).toEqual({ nodes: [], edges: [], truncated: false })
  })

  it('caps graph edges and reports truncation for oversized resolved graphs', () => {
    const dependencies = Array.from({ length: 50 }, (_, index) => ({
      appId: `leaf-${index}`, versionConstraint: '*',
    }))
    const catalog: ApplicationDependencyNode[] = Array.from({ length: 101 }, (_, index) => ({
      appId: `node-${index}`, version: '1.0.0', dependencies,
    }))
    const selected = Object.fromEntries(catalog.map((node) => [node.appId, node.version]))
    const order = catalog.map((node) => `${node.appId}@${node.version}`)
    for (let index = 0; index < 50; index += 1) {
      const appId = `leaf-${index}`
      catalog.push({ appId, version: '1.0.0', dependencies: [] })
      selected[appId] = '1.0.0'
      order.push(`${appId}@1.0.0`)
    }
    const graph = buildApplicationDependencyGraph({ status: 'resolved', order, selected, issue: undefined }, catalog)
    expect(graph.edges).toHaveLength(5_000)
    expect(graph.truncated).toBe(true)
  })
})
