import { describe, expect, it } from 'vitest'
import { buildHisVersionSourcePolicy, validateHisVersionSourceIdentity, type HisVersionSourceAllowlist } from './version-sources.js'

const allowlist: HisVersionSourceAllowlist = {
  githubRepositories: ['acme/docker'],
  registryHosts: ['ghcr.io'],
  aptPackages: ['nginx', 'docker-ce'],
  serviceIds: ['swag', 'docker'],
}

describe('HIS version source policy', () => {
  it('accepts only exact server-allowlisted provider identities', () => {
    expect(validateHisVersionSourceIdentity('github-release', 'acme/docker', allowlist)).toBe(true)
    expect(validateHisVersionSourceIdentity('oci-registry', 'ghcr.io/acme/docker:stable', allowlist)).toBe(true)
    expect(validateHisVersionSourceIdentity('apt-package', 'nginx', allowlist)).toBe(true)
    expect(validateHisVersionSourceIdentity('service-probe', 'swag', allowlist)).toBe(true)
    expect(validateHisVersionSourceIdentity('his-manifest', 'his-installer', allowlist)).toBe(true)
  })

  it('rejects arbitrary URLs, unlisted hosts, repositories and packages', () => {
    expect(validateHisVersionSourceIdentity('github-release', 'https://github.com/acme/docker', allowlist)).toBe(false)
    expect(validateHisVersionSourceIdentity('github-release', 'unknown/docker', allowlist)).toBe(false)
    expect(validateHisVersionSourceIdentity('oci-registry', 'evil.example/acme/image', allowlist)).toBe(false)
    expect(validateHisVersionSourceIdentity('apt-package', 'curl', allowlist)).toBe(false)
  })

  it('rejects traversal, control characters, URL fragments and encoded host tricks', () => {\n    const malicious = ['../docker', 'acme/docker\\nInjected: yes', 'acme/docker#latest', 'https://ghcr.io/acme/docker', 'ghcr.io\\\\evil/image', 'ghcr.io/@evil/image']\n    for (const sourceId of malicious) {\n      expect(validateHisVersionSourceIdentity('github-release', sourceId, allowlist)).toBe(false)\n      expect(validateHisVersionSourceIdentity('oci-registry', sourceId, allowlist)).toBe(false)\n    }\n  })\n\n  it('creates disabled-by-default policies with bounded freshness', () => {
    expect(buildHisVersionSourcePolicy({ serviceId: 'docker', sourceKind: 'oci-registry', sourceId: 'ghcr.io/acme/docker' }, allowlist))
      .toMatchObject({ enabled: false, maxAgeSeconds: 86400 })
    expect(() => buildHisVersionSourcePolicy({
      serviceId: 'docker', sourceKind: 'oci-registry', sourceId: 'evil.example/image', enabled: true,
    }, allowlist)).toThrow()
    expect(() => buildHisVersionSourcePolicy({
      serviceId: 'docker', sourceKind: 'apt-package', sourceId: 'nginx', maxAgeSeconds: 10,
    }, allowlist)).toThrow()
  })
})
