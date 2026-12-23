import { ProxmoxApiError } from './client.js'

/** Preserve local overload and client-input statuses; normalize upstream 5xx failures. */
export function proxmoxRouteErrorStatus(error: unknown): number {
  const status = error instanceof ProxmoxApiError
    ? error.status
    : error && typeof error === 'object' && 'status' in error
      ? Number(error.status)
      : undefined
  if (status === 503) return 503
  return Number.isInteger(status) && status! >= 400 && status! < 500 ? status! : 502
}

export function isProxmoxOverload(error: unknown): boolean {
  return proxmoxRouteErrorStatus(error) === 503
}
