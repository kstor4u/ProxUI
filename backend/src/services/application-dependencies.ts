export type ApplicationDependencyDefinition = { appId: string; versionConstraint: string }
export type ApplicationDependencyNode = { appId: string; version: string; dependencies: ApplicationDependencyDefinition[] }
export type ApplicationDependencyResolutionStatus = 'resolved' | 'missing' | 'version_conflict' | 'cycle' | 'unsupported'

// Keep untrusted catalog snapshots bounded before sorting or traversing their graph.
const MAX_CATALOG_ENTRIES = 1000
const MAX_DEPENDENCIES_PER_ENTRY = 50
const MAX_DEPENDENCY_DEPTH = 100

function parseVersion(value: string): [number, number, number] | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value)
  if (!match) return null
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])]
  return parts.every(Number.isSafeInteger) ? parts as [number, number, number] : null
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareVersion(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1
  return 0
}

function satisfies(version: [number, number, number], constraint: string): boolean | 'unsupported' {
  if (constraint === '*') return true
  const operator = /^(\^|~|>=|<=|>|<)?(.+)$/.exec(constraint)
  if (!operator) return 'unsupported'
  const expected = parseVersion(operator[2]!)
  if (!expected) return 'unsupported'
  const comparison = compareVersion(version, expected)
  switch (operator[1] ?? '=') {
    case '=': return comparison === 0
    case '>': return comparison > 0
    case '>=': return comparison >= 0
    case '<': return comparison < 0
    case '<=': return comparison <= 0
    case '^': {
      if (comparison < 0) return false
      const upper: [number, number, number] = expected[0] > 0
        ? [expected[0] + 1, 0, 0]
        : expected[1] > 0 ? [0, expected[1] + 1, 0] : [0, 0, expected[2] + 1]
      return compareVersion(version, upper) < 0
    }
    case '~': return comparison >= 0 && version[0] === expected[0] && version[1] === expected[1]
    default: return 'unsupported'
  }
}

/** Resolve one immutable catalog snapshot into a deterministic dependency-first order. */
export function resolveApplicationDependencies(input: {
  catalog: ApplicationDependencyNode[]
  root: { appId: string; version: string }
}) {
  if (!Array.isArray(input.catalog) || input.catalog.length > MAX_CATALOG_ENTRIES || !input.root
    || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(input.root.appId) || !parseVersion(input.root.version)) {
    return { status: 'unsupported' as const, order: [], selected: {}, issue: { appId: input.root?.appId ?? '' } }
  }
  const catalog = new Map<string, ApplicationDependencyNode[]>()
  const definitionKeys = new Set<string>()
  for (const entry of input.catalog) {
    if (!entry || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(entry.appId) || !parseVersion(entry.version)
      || !Array.isArray(entry.dependencies) || entry.dependencies.length > MAX_DEPENDENCIES_PER_ENTRY) {
      return { status: 'unsupported' as const, order: [], selected: {}, issue: { appId: typeof entry?.appId === 'string' ? entry.appId : '', version: typeof entry?.version === 'string' ? entry.version : undefined } }
    }
    const definitionKey = entry.appId + '@' + entry.version
    if (definitionKeys.has(definitionKey)) {
      return { status: 'unsupported' as const, order: [], selected: {}, issue: { appId: entry.appId, version: entry.version } }
    }
    definitionKeys.add(definitionKey)
    const versions = catalog.get(entry.appId) ?? []
    versions.push(entry)
    catalog.set(entry.appId, versions)
  }
  for (const versions of catalog.values()) {
    versions.sort((a, b) => {
      const left = parseVersion(a.version)
      const right = parseVersion(b.version)
      return left && right ? compareVersion(right, left) : compareText(b.version, a.version)
    })
  }

  const rootCandidates = catalog.get(input.root.appId) ?? []
  const root = rootCandidates.find((entry) => entry.version === input.root.version)
  if (!root) return { status: 'missing' as const, order: [], selected: {}, issue: { appId: input.root.appId, version: input.root.version } }

  const selected = new Map<string, string>()
  const visiting: string[] = []
  const visited = new Set<string>()
  const order: string[] = []
  let issue: { appId: string; version?: string; dependency?: string } | undefined
  let status: ApplicationDependencyResolutionStatus = 'resolved'

  const visit = (entry: ApplicationDependencyNode): boolean => {
    const existingVersion = selected.get(entry.appId)
    if (existingVersion && existingVersion !== entry.version) {
      status = 'version_conflict'
      issue = { appId: entry.appId, version: entry.version }
      return false
    }
    if (visiting.includes(entry.appId)) {
      status = 'cycle'
      issue = { appId: entry.appId, dependency: [...visiting, entry.appId].join(' -> ') }
      return false
    }
    const key = entry.appId + '@' + entry.version
    if (visited.has(key)) return true
    if (visiting.length >= MAX_DEPENDENCY_DEPTH) {
      status = 'unsupported'
      issue = { appId: entry.appId, dependency: 'maximum dependency depth exceeded' }
      return false
    }
    selected.set(entry.appId, entry.version)
    visiting.push(entry.appId)
    for (const dependency of [...entry.dependencies].sort((a, b) => compareText(String(a?.appId), String(b?.appId)))) {
      if (!dependency || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(dependency.appId)
        || typeof dependency.versionConstraint !== 'string'
        || (dependency.versionConstraint !== '*' && !parseVersion(dependency.versionConstraint.replace(/^(?:\^|~|>=|<=|>|<)/, '')))) {
        status = 'unsupported'
        issue = { appId: entry.appId, dependency: String(dependency?.appId ?? 'invalid') }
        return false
      }
      const candidates = catalog.get(dependency.appId)
      if (!candidates?.length) {
        status = 'missing'
        issue = { appId: dependency.appId, dependency: entry.appId }
        return false
      }
      let unsupported = false
      const match = candidates.find((candidate) => {
        const parsed = parseVersion(candidate.version)
        if (!parsed) { unsupported = true; return false }
        const result = satisfies(parsed, dependency.versionConstraint)
        if (result === 'unsupported') { unsupported = true; return false }
        return result
      })
      if (!match) {
        status = unsupported ? 'unsupported' : 'version_conflict'
        issue = { appId: dependency.appId, dependency: entry.appId, version: dependency.versionConstraint }
        return false
      }
      if (!visit(match)) return false
    }
    visiting.pop()
    visited.add(key)
    order.push(key)
    return true
  }

  visit(root)
  return {
    status,
    order: status === 'resolved' ? order : [],
    selected: status === 'resolved' ? Object.fromEntries([...selected.entries()].sort(([a], [b]) => compareText(a, b))) : {},
    issue,
  }
}
