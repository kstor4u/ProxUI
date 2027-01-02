import { describe, expect, it } from 'vitest'
import { buildApplicationCatalogEntry, applicationCatalogEntryInputSchema } from './application-catalog.js'

const input = () => ({
  schemaVersion: 1,
  appId: 'paperless-ngx',
  version: '2.14.7',
  displayName: 'Paperless-ngx',
  publisher: 'Paperless-ngx Project',
  license: 'GPL-3.0',
  categories: ['documents', 'productivity'],
  architectures: ['amd64'],
  guestTypes: ['lxc', 'qemu'],
  resources: {
    minimum: { vcpu: 2, memoryMiB: 2048, diskGiB: 20 },
    recommended: { vcpu: 4, memoryMiB: 4096, diskGiB: 80 },
  },
  compatibility: { minProxmoxVersion: '8.2.0', maxProxmoxVersionExclusive: '9.0.0', requiredStorageTypes: ['zfspool'], requiredBridges: ['vmbr0'] },
  dependencies: [{ appId: 'postgresql', versionConstraint: '^16.0.0' }],
  documentationUrl: 'https://docs.paperless-ngx.com/',
  source: { kind: 'github-release', locator: 'paperless-ngx/paperless-ngx', digest: 'a'.repeat(64) },
})

describe('ProxUI application catalog contract', () => {
  it('builds a deterministic unverified entry and never enables execution', () => {
    const first = buildApplicationCatalogEntry(input())
    const second = buildApplicationCatalogEntry(input())
    expect(first.definitionDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(first.definitionDigest).toBe(second.definitionDigest)
    expect(first.trustState).toBe('unverified')
    expect(first.executionAvailable).toBe(false)
  })

  it('rejects unknown fields, non-HTTPS documentation URLs and embedded credentials', () => {
    expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), command: 'sh -c id' }).success).toBe(false)
    expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), documentationUrl: 'http://example.com' }).success).toBe(false)
    expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), documentationUrl: 'https://user:pass@example.com' }).success).toBe(false)
  })

  it('rejects insufficient resource recommendations, self dependencies and duplicate dependencies', () => {
    const insufficient = input()
    insufficient.resources.recommended.memoryMiB = 1024
    expect(applicationCatalogEntryInputSchema.safeParse(insufficient).success).toBe(false)
    const self = input()
    self.dependencies = [{ appId: self.appId, versionConstraint: '*' }]
    expect(applicationCatalogEntryInputSchema.safeParse(self).success).toBe(false)
    const duplicate = input()
    duplicate.dependencies.push({ appId: 'postgresql', versionConstraint: '^16.0.0' })
    expect(applicationCatalogEntryInputSchema.safeParse(duplicate).success).toBe(false)
  })


  it('defaults legacy entries to unknown compatibility requirements', () => {
    const legacy: Record<string, unknown> = input()
    delete legacy.compatibility
    const result = buildApplicationCatalogEntry(legacy)
    expect(result.compatibility).toEqual({ requiredStorageTypes: [], requiredBridges: [] })
  })

  it('rejects reversed Proxmox compatibility ranges', () => {
    const value = input()
    value.compatibility.minProxmoxVersion = '9.0.0'
    value.compatibility.maxProxmoxVersionExclusive = '8.0.0'
    expect(applicationCatalogEntryInputSchema.safeParse(value).success).toBe(false)
  })

  it('requires an immutable source digest and bounded identifiers', () => {
    expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), source: { ...input().source, digest: 'bad' } }).success).toBe(false)
    expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), appId: '../shell' }).success).toBe(false)
  })
  it('rejects unsafe URL schemes, malformed source locators and unsupported enums', () => {
    for (const documentationUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.test/file']) {
      expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), documentationUrl }).success).toBe(false)
    }
    for (const locator of ['../etc/passwd', 'https://attacker.test/manifest', 'x'.repeat(201)]) {
      expect(applicationCatalogEntryInputSchema.safeParse({
        ...input(), source: { ...input().source, locator },
      }).success).toBe(false)
    }
    expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), architectures: ['riscv64'] }).success).toBe(false)
    expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), guestTypes: ['docker'] }).success).toBe(false)
  })

  it('survives deterministic malformed-identifier fuzz cases without accepting unsafe values', () => {
    const fragments = ['../', 'https://', 'file:', ' ', '\\n', '\\0', '?', '#', '@', ':', '\\\\', 'UPPER', 'é', '<script>']
    const candidates = Array.from({ length: 256 }, (_, index) => fragments[index % fragments.length] + 'app-' + index)
    for (const appId of candidates) {
      expect(() => applicationCatalogEntryInputSchema.safeParse({ ...input(), appId })).not.toThrow()
      expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), appId }).success).toBe(false)
    }
  })
  it('enforces collection bounds and strict nested resource shapes', () => {
    expect(applicationCatalogEntryInputSchema.safeParse({
      ...input(), categories: Array.from({ length: 21 }, (_, index) => 'category-' + index),
    }).success).toBe(false)
    expect(applicationCatalogEntryInputSchema.safeParse({
      ...input(), dependencies: Array.from({ length: 51 }, (_, index) => ({
        appId: 'dependency-' + index, versionConstraint: '*',
      })),
    }).success).toBe(false)
    const extraResourceField = input()
    ;(extraResourceField.resources.minimum as Record<string, unknown>).command = 'id'
    expect(applicationCatalogEntryInputSchema.safeParse(extraResourceField).success).toBe(false)
  })


  it('keeps catalog versions and dependency constraints aligned with the resolver grammar', () => {
    for (const version of ['1.2.3-alpha.1', '1.2.3+build.4', '999999999999999999999.0.0']) {
      expect(applicationCatalogEntryInputSchema.safeParse({ ...input(), version }).success).toBe(false)
    }
    for (const versionConstraint of ['^16.0', '>=16.0.0 <17.0.0', 'latest', '==16.0.0', '^999999999999999999999.0.0']) {
      const value = input()
      value.dependencies = [{ appId: 'postgresql', versionConstraint }]
      expect(applicationCatalogEntryInputSchema.safeParse(value).success).toBe(false)
    }
    for (const versionConstraint of ['*', '16.0.0', '^16.0.0', '~16.0.0', '>=16.0.0', '<17.0.0']) {
      const value = input()
      value.dependencies = [{ appId: 'postgresql', versionConstraint }]
      expect(applicationCatalogEntryInputSchema.safeParse(value).success).toBe(true)
    }
  })


  it('canonicalizes equivalent catalog payloads before computing the definition digest', () => {
    const original = input()
    const reordered = Object.fromEntries(Object.entries(original).reverse()) as typeof original
    reordered.resources = {
      recommended: { ...original.resources.recommended },
      minimum: { ...original.resources.minimum },
    }
    reordered.source = {
      digest: original.source.digest,
      locator: original.source.locator,
      kind: original.source.kind,
    }

    const first = buildApplicationCatalogEntry(original)
    const equivalent = buildApplicationCatalogEntry(reordered)
    const changed = buildApplicationCatalogEntry({
      ...original,
      displayName: 'Paperless-ngx Community',
    })

    expect(equivalent.definitionDigest).toBe(first.definitionDigest)
    expect(changed.definitionDigest).not.toBe(first.definitionDigest)
  })

})
