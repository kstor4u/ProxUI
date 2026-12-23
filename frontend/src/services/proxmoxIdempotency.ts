export function isProxmoxMutationRequest(method: string | undefined, url: string | undefined): boolean {
  if (!method || !url || !['post', 'put', 'patch', 'delete'].includes(method.toLowerCase())) return false
  const path = url.split('?', 1)[0] ?? ''
  return /\/proxmox\/servers\/[^/]+\/guests\/(?:qemu|lxc|[^/]+\/(?:qemu|lxc)\/\d+\/(?:actions|config|disk\/resize|network|snapshots(?:\/[^/]+(?:\/rollback)?)?|backups(?:\/restore)?))$/.test(path)
}

export function proxmoxMutationFingerprint(method: string, url: string, data: unknown): string {
  const serialized = typeof data === 'string' ? data : JSON.stringify(data ?? null)
  const value = method.toUpperCase() + ':' + url.split('?', 1)[0] + ':' + serialized
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code, 0x85ebca6b)
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0')
}

export function shouldRetainProxmoxMutationKey(
  status: number | undefined,
  responseData: unknown,
  hasResponse: boolean,
): boolean {
  if (!hasResponse || status === undefined || status >= 500) return true
  if (responseData && typeof responseData === 'object') {
    const data = responseData as Record<string, unknown>
    if (data.state === 'unknown' || data.inProgress === true) return true
  }
  return false
}
