import { describe, expect, it } from 'vitest'
import { resolveApplicationResourceProfile } from './application-resource-profiles.js'

const declared = {
  minimum: { vcpu: 2, memoryMiB: 2048, diskGiB: 20 },
  recommended: { vcpu: 4, memoryMiB: 4096, diskGiB: 80 },
}

describe('resolveApplicationResourceProfile', () => {
  it('resolves minimal and recommended allocations from the immutable declaration', () => {
    expect(resolveApplicationResourceProfile(declared, 'minimal')).toEqual({
      profile: 'minimal',
      resources: declared.minimum,
    })
    expect(resolveApplicationResourceProfile(declared, 'recommended')).toEqual({
      profile: 'recommended',
      resources: declared.recommended,
    })
  })

  it('accepts custom allocations above minimum, including values above recommendation', () => {
    expect(resolveApplicationResourceProfile(declared, 'custom', {
      vcpu: 8, memoryMiB: 8192, diskGiB: 160,
    })).toEqual({
      profile: 'custom',
      resources: { vcpu: 8, memoryMiB: 8192, diskGiB: 160 },
    })
  })

  it('rejects custom allocations below any declared minimum', () => {
    for (const custom of [
      { vcpu: 1, memoryMiB: 4096, diskGiB: 80 },
      { vcpu: 4, memoryMiB: 1024, diskGiB: 80 },
      { vcpu: 4, memoryMiB: 4096, diskGiB: 10 },
    ]) {
      expect(() => resolveApplicationResourceProfile(declared, 'custom', custom))
        .toThrow('Custom resource allocation is below the declared minimum')
    }
  })

  it('rejects unsafe, fractional, out-of-range and unknown custom fields', () => {
    for (const custom of [
      { vcpu: Number.MAX_SAFE_INTEGER + 1, memoryMiB: 4096, diskGiB: 80 },
      { vcpu: 2.5, memoryMiB: 4096, diskGiB: 80 },
      { vcpu: 257, memoryMiB: 4096, diskGiB: 80 },
      { vcpu: 4, memoryMiB: 4096, diskGiB: 80, command: 'id' },
      null,
    ]) {
      expect(() => resolveApplicationResourceProfile(declared, 'custom', custom))
        .toThrow('Custom resource allocation is invalid')
    }
  })

  it('rejects custom payloads for named profiles and missing custom allocations', () => {
    expect(() => resolveApplicationResourceProfile(declared, 'minimal', {
      vcpu: 4, memoryMiB: 4096, diskGiB: 80,
    })).toThrow('Custom resources are only valid for the custom profile')
    expect(() => resolveApplicationResourceProfile(declared, 'recommended', {}))
      .toThrow('Custom resources are only valid for the custom profile')
    expect(() => resolveApplicationResourceProfile(declared, 'custom'))
      .toThrow('Custom resource allocation is invalid')
  })

  it('does not mutate the declared template resource profiles', () => {
    const before = structuredClone(declared)
    resolveApplicationResourceProfile(declared, 'custom', { vcpu: 6, memoryMiB: 6144, diskGiB: 120 })
    expect(declared).toEqual(before)
  })
})
