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

  it('fails closed in production when the mutation lock is missing or malformed', () => {
    vi.stubEnv('NODE_ENV', 'production')
    for (const value of ['', 'yes', '0']) {
      vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', value)
      const { response, next } = invoke('POST')
      expect(response.status).toHaveBeenCalledWith(423)
      expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'proxmox_mutations_disabled' }))
      expect(next).not.toHaveBeenCalled()
    }
  })

  it('uses the same lock decision for the middleware and status helper', () => {
    const cases = [
      { nodeEnv: 'production', lock: undefined, locked: true },
      { nodeEnv: 'production', lock: 'invalid', locked: true },
      { nodeEnv: 'production', lock: 'false', locked: false },
      { nodeEnv: 'test', lock: undefined, locked: false },
      { nodeEnv: 'test', lock: 'true', locked: true },
    ]
    for (const testCase of cases) {
      vi.stubEnv('NODE_ENV', testCase.nodeEnv)
      if (testCase.lock === undefined) vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', '')
      else vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', testCase.lock)
      expect(isProxmoxMutationLocked()).toBe(testCase.locked)
      const { response, next } = invoke('POST')
      expect(response.status).toHaveBeenCalledTimes(testCase.locked ? 1 : 0)
      expect(next).toHaveBeenCalledTimes(testCase.locked ? 0 : 1)
    }
  })

  it('ships with the mutation lock enabled in the backend environment template', () => {
    const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8')
    expect(example).toMatch(/^PROXMOX_MUTATIONS_DISABLED=true$/m)
  })

  it('requires an explicit false operator override to enable production mutations', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', 'false')
    const { response, next } = invoke('POST')
    expect(response.status).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledOnce()
  })

  it('preserves development/test mutation behavior when the deployment lock is unset', () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('PROXMOX_MUTATIONS_DISABLED', '')
    const { response, next } = invoke('POST')
    expect(response.status).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledOnce()
  })
})
