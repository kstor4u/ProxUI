import { describe, expect, it, vi } from 'vitest'
import { collectGithubReleaseVersion, HisVersionCollectorError } from './version-collector.js'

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

  it('rejects unbounded timeouts and freshness windows', async () => {
    await expect(collectGithubReleaseVersion({
      repository: 'acme/proxui', allowedRepositories: ['acme/proxui'], maxAgeSeconds: 3600, timeoutMs: 20000,
    })).rejects.toMatchObject({ code: 'not_allowed' })
  })
})
