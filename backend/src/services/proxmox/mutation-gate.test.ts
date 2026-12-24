import { readFileSync } from 'node:fs'
import type { NextFunction, Request, Response } from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isProxmoxMutationLocked, requireProxmoxMutationGate } from './mutation-gate.js'

function invoke(method: string) {
  const response = {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  }
  const next = vi.fn() as unknown as NextFunction
  requireProxmoxMutationGate({ method } as Request, response as unknown as Response, next)
  return { response, next }
}

describe('Proxmox mutation safety gate', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('blocks every mutating HTTP method with a non-cacheable 423 when locked', () => {
    vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', 'true')
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const { response, next } = invoke(method)
      expect(response.status).toHaveBeenCalledWith(423)
      expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
      expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'proxmox_mutations_disabled' }))
      expect(next).not.toHaveBeenCalled()
    }
  })

  it('keeps read-only methods available while locked', () => {
    vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', 'true')
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const { response, next } = invoke(method)
      expect(response.status).not.toHaveBeenCalled()
      expect(next).toHaveBeenCalledOnce()
    }
  })


  it('fails closed in production unless mutations are explicitly enabled', () => {
    vi.stubEnv('NODE_ENV', 'production')
    for (const value of ['', 'true', '1', 'invalid']) {
      vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', value)
      expect(isProxmoxMutationLocked()).toBe(true)
    }
    vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', 'false')
    expect(isProxmoxMutationLocked()).toBe(false)
  })

  it('is mounted on every guest route family that can mutate Proxmox', () => {
    const routeFiles = [
      'proxmox.ts',
      'proxmox-snapshots.ts',
      'proxmox-backups.ts',
      'proxmox-provisioning.ts',
    ]
    for (const routeFile of routeFiles) {
      const source = readFileSync(new URL('../../routes/' + routeFile, import.meta.url), 'utf8')
      expect(source).toMatch(/Router\.use\('\/servers\/:id\/guests', requireProxmoxMutationGate\)/)
    }
  })

  it('preserves existing mutation behavior when the deployment lock is unset', () => {
    vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', '')
    const { response, next } = invoke('POST')
    expect(response.status).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledOnce()
  })
})
