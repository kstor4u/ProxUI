import type { NextFunction, Request, Response } from 'express'

const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export function requireProxmoxMutationGate(req: Request, res: Response, next: NextFunction): void {
  if (process.env.PROXMOX_MUTATIONS_DISABLED === 'true' && !READ_ONLY_METHODS.has(req.method.toUpperCase())) {
    res.setHeader('Cache-Control', 'no-store')
    res.status(423).json({
      error: 'Les mutations Proxmox sont verrouillées par la configuration de sécurité.',
      code: 'proxmox_mutations_disabled',
    })
    return
  }
  next()
}
