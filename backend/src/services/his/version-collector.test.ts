import { describe, expect, it, vi } from 'vitest'
import { collectGithubReleaseVersion, collectOciRegistryVersion, HisVersionCollectorError } from './version-collector.js'

function response(payload: unknown, status = 200, contentType = 'application/json') {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': contentType } })
}

describe('HIS GitHub release version collector', () => {
  it('fetches only an allowlisted repository and returns fresh SemVer evidence', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ tag_name: 'v2.66.1' }))
    const result = await collectGithubReleaseVersion({
      repository: 'acme/proxui',
      allowedRepositories: ['acme/proxui'],
      maxAgeSeconds: 3600,
      now: new Date('2026-12-22T10:00:00.000Z'),
      fetcher,
    })
    expect(result).toEqual({
      value: '2.66.1',
      source: 'github-release',
      observedAt: '2026-12-22T10:00:00.000Z',
      maxAgeSeconds: 3600,
    })
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('https://api.github.com/repos/acme/proxui/releases/latest')
  })

  it('rejects repositories outside the allowlist and invalid versions', async () => {
    await expect(collectGithubReleaseVersion({
      repository: 'evil/repo', allowedRepositories: ['acme/proxui'], maxAgeSeconds: 3600,
      fetcher: vi.fn<typeof fetch>(),
    })).rejects.toMatchObject({ code: 'not_allowed' })
    await expect(collectGithubReleaseVersion({
      repository: 'acme/proxui', allowedRepositories: ['acme/proxui'], maxAgeSeconds: 3600,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(response({ tag_name: 'latest' })),
    })).rejects.toBeInstanceOf(HisVersionCollectorError)
  })

  it('rejects non-JSON, oversized and failed responses', async () => {
    await expect(collectGithubReleaseVersion({
      repository: 'acme/proxui', allowedRepositories: ['acme/proxui'], maxAgeSeconds: 3600,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(response({ tag_name: '2.0.0' }, 200, 'text/plain')),
    })).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(collectGithubReleaseVersion({
      repository: 'acme/proxui', allowedRepositories: ['acme/proxui'], maxAgeSeconds: 3600,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(70 * 1024), {
        headers: { 'content-type': 'application/json' },
      })),
    })).rejects.toMatchObject({ code: 'too_large' })
    await expect(collectGithubReleaseVersion({
      repository: 'acme/proxui', allowedRepositories: ['acme/proxui'], maxAgeSeconds: 3600,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(response({}, 503)),
    })).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('rejects redirects and malformed repository identifiers without following them', async () => {
    const redirectFetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://attacker.example/latest' } }))
    await expect(collectGithubReleaseVersion({ repository: 'acme/proxui', allowedRepositories: ['acme/proxui'], maxAgeSeconds: 3600, fetcher: redirectFetcher }))
      .rejects.toMatchObject({ code: 'unavailable' })
    for (const repository of ['../other/repo', 'acme/repo?x=1', 'https://github.com/acme/repo', 'acme\\repo', 'a'.repeat(300)]) {
      const fetcher = vi.fn<typeof fetch>()
      await expect(collectGithubReleaseVersion({ repository, allowedRepositories: [repository], maxAgeSeconds: 3600, fetcher }))
        .rejects.toMatchObject({ code: 'not_allowed' })
      expect(fetcher).not.toHaveBeenCalled()
    }
  })
  it('rejects unbounded timeouts and freshness windows', async () => {
    await expect(collectGithubReleaseVersion({
      repository: 'acme/proxui', allowedRepositories: ['acme/proxui'], maxAgeSeconds: 3600, timeoutMs: 20000,
    })).rejects.toMatchObject({ code: 'not_allowed' })
  })
})

describe('HIS OCI registry version collector', () => {
  it('fetches one allowlisted registry manifest and prefers the OCI version annotation', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 2,
      annotations: { 'org.opencontainers.image.version': '3.2.1' },
    }), {
      status: 200,
      headers: { 'content-type': 'application/vnd.oci.image.manifest.v1+json', 'docker-content-digest': 'sha256:' + 'a'.repeat(64) },
    }))
    const result = await collectOciRegistryVersion({
      sourceId: 'ghcr.io/acme/paperless:latest',
      allowedRegistryHosts: ['ghcr.io'],
      maxAgeSeconds: 3600,
      now: new Date('2026-12-22T10:00:00.000Z'),
      fetcher,
    })
    expect(result).toEqual({
      value: '3.2.1', source: 'container-image',
      observedAt: '2026-12-22T10:00:00.000Z', maxAgeSeconds: 3600,
    })
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('https://ghcr.io/v2/acme/paperless/manifests/latest')
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', redirect: 'error' })
  })

  it('uses the immutable manifest digest when no SemVer annotation or tag exists', async () => {
    const digest = 'sha256:' + 'b'.repeat(64)
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ schemaVersion: 2 }), {
      headers: { 'content-type': 'application/json', 'docker-content-digest': digest },
    }))
    const result = await collectOciRegistryVersion({
      sourceId: 'ghcr.io/acme/paperless:latest', allowedRegistryHosts: ['ghcr.io'],
      maxAgeSeconds: 3600, fetcher,
    })
    expect(result.value).toBe(digest)
  })

  it('rejects non-allowlisted hosts, path traversal and oversized/invalid manifests', async () => {
    const fetcher = vi.fn<typeof fetch>()
    await expect(collectOciRegistryVersion({
      sourceId: 'evil.example/acme/image:latest', allowedRegistryHosts: ['ghcr.io'], maxAgeSeconds: 3600, fetcher,
    })).rejects.toMatchObject({ code: 'not_allowed' })
    for (const sourceId of ['ghcr.io/acme/../image:latest', 'https://ghcr.io/acme/image:latest', 'ghcr.io/acme/image?x=1']) {
      await expect(collectOciRegistryVersion({ sourceId, allowedRegistryHosts: ['ghcr.io'], maxAgeSeconds: 3600, fetcher }))
        .rejects.toMatchObject({ code: 'not_allowed' })
    }
    expect(fetcher).not.toHaveBeenCalled()
    await expect(collectOciRegistryVersion({
      sourceId: 'ghcr.io/acme/image:latest', allowedRegistryHosts: ['ghcr.io'], maxAgeSeconds: 3600,
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(70 * 1024), {
        headers: { 'content-type': 'application/json' },
      })),
    })).rejects.toMatchObject({ code: 'too_large' })
  })

  it('does not follow redirects and fails closed on registry authentication errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
      status: 302, headers: { location: 'https://attacker.example/manifest' },
    }))
    await expect(collectOciRegistryVersion({
      sourceId: 'ghcr.io/acme/image:latest', allowedRegistryHosts: ['ghcr.io'], maxAgeSeconds: 3600, fetcher,
    })).rejects.toMatchObject({ code: 'unavailable' })
    const unauthorized = vi.fn<typeof fetch>().mockResolvedValue(response({}, 401))
    await expect(collectOciRegistryVersion({
      sourceId: 'ghcr.io/acme/image:latest', allowedRegistryHosts: ['ghcr.io'], maxAgeSeconds: 3600, fetcher: unauthorized,
    })).rejects.toMatchObject({ code: 'unavailable' })
  })
})
