import type { NextFunction, Request, Response } from 'express'

const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export function isProxmoxMutationLocked(): boolean {
  return process.env.PROXMOX_MUTATIONS_DISABLED === 'true'
    || (process.env.NODE_ENV === 'production' && process.env.PROXMOX_MUTATIONS_DISABLED !== 'false')
}

export function requireProxmoxMutationGate(req: Request, res: Response, next: NextFunction): void {
  const explicitlyLocked = process.env.PROXMOX_MUTATIONS_DISABLED === 'true'
  // Production is fail-closed: only an explicit operator override to `false`
  // can enable mutations. Missing or malformed values remain locked.
  const productionDefaultLock = process.env.NODE_ENV === 'production'
    && process.env.PROXMOX_MUTATIONS_DISABLED !== 'false'
  if ((explicitlyLocked || productionDefaultLock) && !READ_ONLY_METHODS.has(req.method.toUpperCase())) {
    res.setHeader('Cache-Control', 'no-store')
    res.status(423).json({
      error: 'Les mutations Proxmox sont verrouillées par la configuration de sécurité.',
      code: 'proxmox_mutations_disabled',
    })
    return
  }
  next()
}
