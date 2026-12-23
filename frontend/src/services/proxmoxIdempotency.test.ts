import { describe, expect, it } from 'vitest'
import {
  isProxmoxMutationRequest,
  proxmoxMutationFingerprint,
  shouldRetainProxmoxMutationKey,
} from './proxmoxIdempotency.js'

describe('Proxmox client idempotency key helpers', () => {
  it('matches only supported guest mutation endpoints', () => {
    expect(isProxmoxMutationRequest('post', '/proxmox/servers/a/guests/node/qemu/100/actions')).toBe(true)
    expect(isProxmoxMutationRequest('put', '/api/proxmox/servers/a/guests/node/lxc/101/disk/resize')).toBe(true)
    expect(isProxmoxMutationRequest('post', '/proxmox/servers/a/guests/qemu')).toBe(true)
    expect(isProxmoxMutationRequest('post', '/proxmox/servers/a/guests/node/qemu/100/backups/restore')).toBe(true)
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
