import { describe, expect, it } from 'vitest'
import { resolveApplicationDependencies, type ApplicationDependencyNode } from './application-dependencies.js'

// Small deterministic generator: keeps failures reproducible without adding a runtime dependency.
function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

function generatedCatalog(seed: number): ApplicationDependencyNode[] {
  const next = random(seed)
  const count = 1 + Math.floor(next() * 24)
  const leaves: ApplicationDependencyNode[] = Array.from({ length: count }, (_, index) => {
    const major = 1 + Math.floor(next() * 8)
    const minor = Math.floor(next() * 20)
    const patch = Math.floor(next() * 50)
    return {
      appId: `dependency-${String(index).padStart(2, '0')}`,
      version: `${major}.${minor}.${patch}`,
      dependencies: [],
    }
  })
  const root: ApplicationDependencyNode = {
    appId: 'generated-root',
    version: '1.0.0',
    dependencies: leaves.map((entry) => ({
      appId: entry.appId,
      versionConstraint: entry.version,
    })),
  }
  return [root, ...leaves]
}

function shuffled<T>(values: T[], seed: number): T[] {
  const next = random(seed)
  const result = [...values]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(next() * (index + 1))
    ;[result[index], result[target]] = [result[target]!, result[index]!]
  }
  return result
}

describe('application dependency resolver generated invariants', () => {
  it('resolves generated DAGs deterministically regardless of catalog order', () => {
    for (let seed = 1; seed <= 160; seed += 1) {
      const value = generatedCatalog(seed)
      const root = { appId: 'generated-root', version: '1.0.0' }
      const first = resolveApplicationDependencies({ catalog: value, root })
      const reordered = resolveApplicationDependencies({ catalog: shuffled(value, seed * 17), root })

      expect(first.status, `seed ${seed}`).toBe('resolved')
      expect(reordered).toEqual(first)
      expect(first.order).toHaveLength(value.length)

      const positions = new Map(first.order.map((key, index) => [key, index]))
      for (const entry of value) {
        const parentPosition = positions.get(`${entry.appId}@${entry.version}`)
        expect(parentPosition, `missing node at seed ${seed}`).toBeDefined()
        for (const dependency of entry.dependencies) {
          const selectedKey = first.order.find((key) => key.startsWith(`${dependency.appId}@`))
          expect(selectedKey, `missing selection at seed ${seed}`).toBeDefined()
          expect(positions.get(selectedKey!)).toBeLessThan(parentPosition!)
        }
      }
      expect(first.order.at(-1)).toBe('generated-root@1.0.0')
    }
  })

  it('fails closed for generated malformed catalog entries without partial selections', () => {
    const malformedEntries: unknown[] = [
      null,
      false,
      {},
      { appId: 'bad id', version: '1.0.0', dependencies: [] },
      { appId: 'valid', version: '1.0', dependencies: [] },
      { appId: 'valid', version: '1.0.0', dependencies: null },
      { appId: 'valid', version: '1.0.0', dependencies: Array.from({ length: 51 }, () => ({ appId: 'dep', versionConstraint: '*' })) },
    ]

    for (const [index, entry] of malformedEntries.entries()) {
      const result = resolveApplicationDependencies({
        catalog: [entry] as ApplicationDependencyNode[],
        root: { appId: 'valid', version: '1.0.0' },
      })
      expect(result.status, `malformed case ${index}`).toBe('unsupported')
      expect(result.order).toEqual([])
      expect(result.selected).toEqual({})
    }
  })
  it('fails closed for 96 generated dependency cycles of different lengths', () => {
    for (let seed = 1; seed <= 96; seed += 1) {
      const next = random(seed * 101)
      const count = 2 + Math.floor(next() * 29)
      const nodes: ApplicationDependencyNode[] = Array.from({ length: count }, (_, index) => ({
        appId: `cycle-${seed}-${index}`,
        version: '1.0.0',
        dependencies: [{
          appId: `cycle-${seed}-${(index + 1) % count}`,
          versionConstraint: '*',
        }],
      }))
      const result = resolveApplicationDependencies({
        catalog: nodes,
        root: { appId: nodes[0]!.appId, version: '1.0.0' },
      })
      expect(result.status, `cycle seed ${seed}`).toBe('cycle')
      expect(result.order).toEqual([])
      expect(result.selected).toEqual({})
    }
  })

  it('fails closed for 64 generated incompatible shared-version graphs', () => {
    for (let seed = 1; seed <= 64; seed += 1) {
      const rootId = `version-root-${seed}`
      const leftId = `version-left-${seed}`
      const rightId = `version-right-${seed}`
      const sharedId = `version-shared-${seed}`
      const catalog: ApplicationDependencyNode[] = [
        { appId: rootId, version: '1.0.0', dependencies: [
          { appId: leftId, versionConstraint: '*' },
          { appId: rightId, versionConstraint: '*' },
        ] },
        { appId: leftId, version: '1.0.0', dependencies: [{ appId: sharedId, versionConstraint: '^1.0.0' }] },
        { appId: rightId, version: '1.0.0', dependencies: [{ appId: sharedId, versionConstraint: '^2.0.0' }] },
        { appId: sharedId, version: '1.4.0', dependencies: [] },
        { appId: sharedId, version: '2.1.0', dependencies: [] },
      ]
      const result = resolveApplicationDependencies({ catalog, root: { appId: rootId, version: '1.0.0' } })
      expect(result.status, `version conflict seed ${seed}`).toBe('version_conflict')
      expect(result.order).toEqual([])
      expect(result.selected).toEqual({})
    }
  })

  it('fails closed for 128 generated missing-dependency references', () => {
    for (let seed = 1; seed <= 128; seed += 1) {
      const root: ApplicationDependencyNode = {
        appId: `missing-root-${seed}`,
        version: '1.0.0',
        dependencies: [{ appId: `not-in-catalog-${seed}`, versionConstraint: '*' }],
      }
      const result = resolveApplicationDependencies({
        catalog: [root],
        root: { appId: root.appId, version: root.version },
      })
      expect(result.status, `missing dependency seed ${seed}`).toBe('missing')
      expect(result.order).toEqual([])
      expect(result.selected).toEqual({})
    }
  })
})
