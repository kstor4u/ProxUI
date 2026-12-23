import { ProxmoxApiError } from './client.js'

/** Preserve local overload and client-input statuses; normalize upstream 5xx failures. */
export function proxmoxRouteErrorStatus(error: unknown): number {
  let status: unknown
  if (error instanceof ProxmoxApiError) status = error.status
  else if (error && typeof error === 'object' && 'status' in error) status = error.status

  if (status === 503) return 503
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500 ? status : 502
}

export function isProxmoxOverload(error: unknown): boolean {
  return proxmoxRouteErrorStatus(error) === 503
}
