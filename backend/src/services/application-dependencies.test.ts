import { describe, expect, it } from 'vitest'
import { resolveApplicationDependencies, type ApplicationDependencyNode } from './application-dependencies.js'

const catalog = (): ApplicationDependencyNode[] => [
  { appId: 'paperless', version: '2.0.0', dependencies: [{ appId: 'postgres', versionConstraint: '^16.0.0' }, { appId: 'redis', versionConstraint: '~7.2.0' }] },
  { appId: 'postgres', version: '16.2.0', dependencies: [] },
  { appId: 'postgres', version: '15.9.0', dependencies: [] },
  { appId: 'redis', version: '7.2.4', dependencies: [] },
]

describe('application dependency resolver', () => {
  it('resolves dependencies in deterministic dependency-first order', () => {
    const result = resolveApplicationDependencies({ catalog: catalog(), root: { appId: 'paperless', version: '2.0.0' } })
    expect(result.status).toBe('resolved')
    expect(result.order).toEqual(['postgres@16.2.0', 'redis@7.2.4', 'paperless@2.0.0'])
    expect(result.selected).toEqual({ paperless: '2.0.0', postgres: '16.2.0', redis: '7.2.4' })
  })

  it('reports missing dependencies and incompatible version constraints', () => {
    const missing = catalog()
    missing[0]!.dependencies.push({ appId: 'unknown', versionConstraint: '*' })
    expect(resolveApplicationDependencies({ catalog: missing, root: { appId: 'paperless', version: '2.0.0' } }).status).toBe('missing')
    const conflict = catalog()
    conflict[0]!.dependencies[0]!.versionConstraint = '^17.0.0'
    expect(resolveApplicationDependencies({ catalog: conflict, root: { appId: 'paperless', version: '2.0.0' } }).status).toBe('version_conflict')
  })

  it('detects cycles and incompatible simultaneous requirements', () => {
    const cycle: ApplicationDependencyNode[] = [
      { appId: 'a', version: '1.0.0', dependencies: [{ appId: 'b', versionConstraint: '*' }] },
      { appId: 'b', version: '1.0.0', dependencies: [{ appId: 'a', versionConstraint: '*' }] },
    ]
    expect(resolveApplicationDependencies({ catalog: cycle, root: { appId: 'a', version: '1.0.0' } }).status).toBe('cycle')
    const conflict: ApplicationDependencyNode[] = [
      { appId: 'root', version: '1.0.0', dependencies: [{ appId: 'a', versionConstraint: '^1.0.0' }, { appId: 'b', versionConstraint: '*' }] },
      { appId: 'a', version: '1.0.0', dependencies: [{ appId: 'shared', versionConstraint: '1.0.0' }] },
      { appId: 'b', version: '1.0.0', dependencies: [{ appId: 'shared', versionConstraint: '2.0.0' }] },
      { appId: 'shared', version: '1.0.0', dependencies: [] },
      { appId: 'shared', version: '2.0.0', dependencies: [] },
    ]
    expect(resolveApplicationDependencies({ catalog: conflict, root: { appId: 'root', version: '1.0.0' } }).status).toBe('version_conflict')
  })

  it('marks unsupported version formats and constraints explicitly', () => {
    const value = catalog()
    value[0]!.dependencies[0]!.versionConstraint = 'latest'
    expect(resolveApplicationDependencies({ catalog: value, root: { appId: 'paperless', version: '2.0.0' } }).status).toBe('unsupported')
  })

  it('rejects an absent root definition without selecting a partial plan', () => {
    const result = resolveApplicationDependencies({ catalog: catalog(), root: { appId: 'missing', version: '1.0.0' } })
    expect(result).toMatchObject({ status: 'missing', order: [], selected: {} })
  })

  it('rejects duplicate or malformed catalog definitions instead of selecting by input order', () => {
    const duplicate = catalog()
    duplicate.push({ appId: 'postgres', version: '16.2.0', dependencies: [] })
    expect(resolveApplicationDependencies({ catalog: duplicate, root: { appId: 'paperless', version: '2.0.0' } }))
      .toMatchObject({ status: 'unsupported', order: [], selected: {} })

    const malformed = catalog()
    malformed.push({ appId: 'not valid', version: '1.0.0', dependencies: [] })
    expect(resolveApplicationDependencies({ catalog: malformed, root: { appId: 'paperless', version: '2.0.0' } }))
      .toMatchObject({ status: 'unsupported', order: [], selected: {} })
  })

  it('rejects unsafe integer versions and malformed runtime dependency constraints', () => {
    const hugeVersion: ApplicationDependencyNode[] = [
      { appId: 'root', version: '1.0.0', dependencies: [] },
      { appId: 'overflow', version: '999999999999999999999.0.0', dependencies: [] },
    ]
    expect(resolveApplicationDependencies({ catalog: hugeVersion, root: { appId: 'root', version: '1.0.0' } }))
      .toMatchObject({ status: 'unsupported', order: [], selected: {} })

    for (const versionConstraint of ['latest', '==1.0.0', '^999999999999999999999.0.0', '1.0', '>=']) {
      const malformed = catalog()
      malformed[0]!.dependencies[0]!.versionConstraint = versionConstraint
      expect(resolveApplicationDependencies({ catalog: malformed, root: { appId: 'paperless', version: '2.0.0' } }))
        .toMatchObject({ status: 'unsupported', order: [], selected: {} })
    }
  })

  it('bounds untrusted catalog size, dependency fan-out and graph depth', () => {
    const oversizedCatalog: ApplicationDependencyNode[] = Array.from({ length: 1001 }, (_, index) => ({
      appId: 'app-' + index,
      version: '1.0.0',
      dependencies: [],
    }))
    expect(resolveApplicationDependencies({
      catalog: oversizedCatalog,
      root: { appId: 'app-0', version: '1.0.0' },
    })).toMatchObject({ status: 'unsupported', order: [], selected: {} })

    const excessiveFanOut: ApplicationDependencyNode[] = [{
      appId: 'root',
      version: '1.0.0',
      dependencies: Array.from({ length: 51 }, (_, index) => ({
        appId: 'dep-' + index,
        versionConstraint: '*',
      })),
    }]
    expect(resolveApplicationDependencies({
      catalog: excessiveFanOut,
      root: { appId: 'root', version: '1.0.0' },
    })).toMatchObject({ status: 'unsupported', order: [], selected: {} })

    const deepGraph: ApplicationDependencyNode[] = Array.from({ length: 102 }, (_, index) => ({
      appId: 'node-' + index,
      version: '1.0.0',
      dependencies: index === 101 ? [] : [{ appId: 'node-' + (index + 1), versionConstraint: '*' }],
    }))
    expect(resolveApplicationDependencies({
      catalog: deepGraph,
      root: { appId: 'node-0', version: '1.0.0' },
    })).toMatchObject({ status: 'unsupported', order: [], selected: {} })
  })

  it('reuses an already-resolved shared node even when a later path reaches the depth limit', () => {
    const deep: ApplicationDependencyNode[] = [
      { appId: 'root', version: '1.0.0', dependencies: [
        { appId: 'a-shallow', versionConstraint: '*' },
        { appId: 'z-deep', versionConstraint: '*' },
      ] },
      { appId: 'a-shallow', version: '1.0.0', dependencies: [{ appId: 'shared', versionConstraint: '*' }] },
      { appId: 'shared', version: '1.0.0', dependencies: [] },
      { appId: 'z-deep', version: '1.0.0', dependencies: [{ appId: 'deep-000', versionConstraint: '*' }] },
    ]
    for (let index = 0; index < 98; index += 1) {
      deep.push({
        appId: 'deep-' + String(index).padStart(3, '0'),
        version: '1.0.0',
        dependencies: [{ appId: index === 97 ? 'shared' : 'deep-' + String(index + 1).padStart(3, '0'), versionConstraint: '*' }],
      })
    }
    const result = resolveApplicationDependencies({ catalog: deep, root: { appId: 'root', version: '1.0.0' } })
    expect(result.status).toBe('resolved')
    expect(result.order.filter((item) => item === 'shared@1.0.0')).toHaveLength(1)
  })

  it('produces an identical dependency resolution for every catalog permutation', () => {
    const entries = catalog()
    const permutations = (items: ApplicationDependencyNode[]): ApplicationDependencyNode[][] => {
      if (items.length <= 1) return [items]
      return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]))
    }
    const expected = resolveApplicationDependencies({ catalog: entries, root: { appId: 'paperless', version: '2.0.0' } })
    for (const permutation of permutations(entries)) {
      expect(resolveApplicationDependencies({ catalog: permutation, root: { appId: 'paperless', version: '2.0.0' } })).toEqual(expected)
    }
  })
  it('produces the same order when independent catalog entries are permuted', () => {
    const entries = catalog()
    const expected = resolveApplicationDependencies({ catalog: entries, root: { appId: 'paperless', version: '2.0.0' } })
    const reversed = resolveApplicationDependencies({ catalog: [...entries].reverse(), root: { appId: 'paperless', version: '2.0.0' } })
    expect(reversed).toEqual(expected)
  })

})
