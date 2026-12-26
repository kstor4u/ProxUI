import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const serviceUrl = new URL('../systemd/proxos-host-agent.service', import.meta.url)
const overlayUrl = new URL('../../deployment/docker-compose.host-network.yml', import.meta.url)
const deploymentGuideUrl = new URL('../../deployment/README.md', import.meta.url)

describe('host agent deployment contract', () => {
  it('keeps the service, socket ACL and optional Compose mount aligned', async () => {
    const [service, overlay, guide] = await Promise.all([
      readFile(serviceUrl, 'utf8'), readFile(overlayUrl, 'utf8'), readFile(deploymentGuideUrl, 'utf8'),
    ])

    expect(service).toContain('User=proxos-net-agent')
    expect(service).toContain('Group=proxos-net-agent')
    expect(service).toContain('RuntimeDirectory=proxos-network-agent')
    expect(service).toContain('RuntimeDirectoryMode=0750')
    expect(service).toContain('StateDirectory=proxos-network-agent')
    expect(service).toContain('StateDirectoryMode=0700')
    expect(service).toContain('UMask=0007')
    expect(service).toContain('HOST_AGENT_SOCKET_PATH=/run/proxos-network-agent/agent.sock')
    expect(service).toContain('RestrictAddressFamilies=AF_UNIX')
    expect(service).toContain('CapabilityBoundingSet=')
    expect(service).toContain('MemoryMax=128M')
    expect(service).toContain('TasksMax=32')
    expect(service).toContain('CPUQuota=50%')
    expect(service).toContain('LimitNOFILE=128')

    expect(overlay).toContain('HOST_NETWORK_SOCKET_PATH: /run/proxos-network-agent/agent.sock')
    expect(overlay).toContain('PROXOS_NETWORK_AGENT_GID')
    expect(overlay).toContain('source: /run/proxos-network-agent')
    expect(overlay).toContain('read_only: true')
    expect(overlay).toContain('create_host_path: false')
    expect(guide).toContain('systemctl enable --now proxos-host-agent.service')
    expect(guide).toContain('/var/lib/proxos-network-agent')
    expect(guide).toContain('private persistent state directory')
    expect(guide).toContain('-f deployment/docker-compose.host-network.yml')
    expect(guide).toContain('groupadd --system proxos-net-agent')
    expect(guide).toContain('useradd --system --gid proxos-net-agent')
    expect(guide).toContain('numeric GID')
  })
})
