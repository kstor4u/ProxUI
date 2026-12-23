import { describe, expect, it } from 'vitest'
import {
  isProxmoxMutationRequest,
  proxmoxMutationFingerprint,
  shouldRetainProxmoxMutationKey,
} from './proxmoxIdempotency.js'

describe('Proxmox client idempotency key helpers', () => {
  it('matches every supported guest mutation endpoint and excludes read-only/server routes', () => {
    const mutations: Array<[string, string]> = [
      ['post', '/proxmox/servers/a/guests/node/qemu/100/actions'],
      ['put', '/api/proxmox/servers/a/guests/node/lxc/101/config'],
      ['put', '/proxmox/servers/a/guests/node/qemu/100/disk/resize'],
      ['put', '/proxmox/servers/a/guests/node/lxc/101/network'],
      ['post', '/proxmox/servers/a/guests/qemu'],
      ['post', '/proxmox/servers/a/guests/lxc'],
      ['post', '/proxmox/servers/a/guests/node/qemu/100/snapshots'],
      ['delete', '/proxmox/servers/a/guests/node/qemu/100/snapshots/before-change'],
      ['post', '/proxmox/servers/a/guests/node/qemu/100/snapshots/before-change/rollback'],
      ['post', '/proxmox/servers/a/guests/node/qemu/100/backups'],
      ['post', '/proxmox/servers/a/guests/node/qemu/100/backups/restore'],
    ]
    for (const [method, url] of mutations) expect(isProxmoxMutationRequest(method, url), url).toBe(true)
    expect(isProxmoxMutationRequest('get', '/proxmox/servers/a/guests/node/qemu/100/actions')).toBe(false)
    expect(isProxmoxMutationRequest('post', '/proxmox/servers')).toBe(false)
    expect(isProxmoxMutationRequest('post', '/proxmox/servers/a/test')).toBe(false)
  })

  it('creates stable local fingerprints for the same method, route and payload', () => {
    expect(proxmoxMutationFingerprint('POST', '/proxmox/servers/a/guests/qemu', { vmid: 100 }))
      .toBe(proxmoxMutationFingerprint('post', '/proxmox/servers/a/guests/qemu', { vmid: 100 }))
    expect(proxmoxMutationFingerprint('POST', '/proxmox/servers/a/guests/qemu', { vmid: 100 }))
      .not.toBe(proxmoxMutationFingerprint('POST', '/proxmox/servers/a/guests/qemu', { vmid: 101 }))
  })

  it('retains the key for ambiguous outcomes and clears it after definitive responses', () => {
    expect(shouldRetainProxmoxMutationKey(undefined, undefined, false)).toBe(true)
    expect(shouldRetainProxmoxMutationKey(502, {}, true)).toBe(true)
    expect(shouldRetainProxmoxMutationKey(409, { state: 'unknown' }, true)).toBe(true)
    expect(shouldRetainProxmoxMutationKey(202, { inProgress: true }, true)).toBe(true)
    expect(shouldRetainProxmoxMutationKey(200, { updated: true }, true)).toBe(false)
    expect(shouldRetainProxmoxMutationKey(409, { error: 'conflict' }, true)).toBe(false)
  })
})
