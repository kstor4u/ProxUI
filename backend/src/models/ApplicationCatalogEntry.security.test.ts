import { describe, expect, it } from 'vitest'
import { ApplicationCatalogEntry } from './ApplicationCatalogEntry.js'

describe('application catalog definition immutability', () => {
  it('freezes every field covered by the signed definition digest', () => {
    const immutablePaths = [
      'schemaVersion', 'appId', 'version', 'displayName', 'publisher', 'license',
      'categories', 'architectures', 'guestTypes',
      'resources.minimum.vcpu', 'resources.minimum.memoryMiB', 'resources.minimum.diskGiB',
      'resources.recommended.vcpu', 'resources.recommended.memoryMiB', 'resources.recommended.diskGiB',
      'compatibility.minProxmoxVersion', 'compatibility.maxProxmoxVersionExclusive',
      'compatibility.requiredStorageTypes', 'compatibility.requiredBridges',
      'dependencies', 'dependencies.0.appId', 'dependencies.0.versionConstraint',
      'documentationUrl', 'source.kind', 'source.locator', 'source.digest', 'definitionDigest',
    ]
    for (const path of immutablePaths) {
      expect(ApplicationCatalogEntry.schema.path(path)?.options.immutable, path).toBe(true)
    }
  })

  it('keeps only trust evidence mutable after a definition is created', () => {
    expect(ApplicationCatalogEntry.schema.path('trustState')?.options.immutable).not.toBe(true)
    expect(ApplicationCatalogEntry.schema.path('signature.keyId')?.options.immutable).not.toBe(true)
    expect(ApplicationCatalogEntry.schema.path('signature.signature')?.options.immutable).not.toBe(true)
    expect(ApplicationCatalogEntry.schema.path('signature.signedAt')?.options.immutable).not.toBe(true)
  })
})
