export type HisVersionSource = 'his-installer' | 'package-manager' | 'container-image' | 'service-probe' | 'github-release'
export interface HisVersionEvidence {
  value: string
  source: HisVersionSource
  observedAt: string
  maxAgeSeconds: number
}
export type HisVersionComparison = 'update-available' | 'current' | 'installed-newer' | 'unknown'

const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

function parseSemver(value: string) {
  const match = semverPattern.exec(value)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4]?.split('.') ?? [],
  }
}

function comparePrerelease(a: string[], b: string[]): number {
  if (!a.length && !b.length) return 0
  if (!a.length) return 1
  if (!b.length) return -1
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index]
    const right = b[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left === right) continue
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric) return Number(left) < Number(right) ? -1 : 1
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return left < right ? -1 : 1
  }
  return 0
}

export function compareHisVersions(
  installed: HisVersionEvidence | undefined,
  available: HisVersionEvidence | undefined,
  now = Date.now(),
): HisVersionComparison {
  if (!installed || !available) return 'unknown'
  const evidenceIsFresh = (item: HisVersionEvidence) => {
    const observed = Date.parse(item.observedAt)
    return Number.isFinite(observed) && observed <= now &&
      Number.isInteger(item.maxAgeSeconds) && item.maxAgeSeconds > 0 &&
      now - observed <= item.maxAgeSeconds * 1000
  }
  if (!evidenceIsFresh(installed) || !evidenceIsFresh(available)) return 'unknown'
  const current = parseSemver(installed.value)
  const candidate = parseSemver(available.value)
  if (!current || !candidate) return 'unknown'
  const order = current.major - candidate.major ||
    current.minor - candidate.minor ||
    current.patch - candidate.patch ||
    comparePrerelease(current.prerelease, candidate.prerelease)
  return order < 0 ? 'update-available' : order > 0 ? 'installed-newer' : 'current'
}
