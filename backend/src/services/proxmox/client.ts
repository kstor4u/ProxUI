import { ProxmoxTargetError, validateProxmoxBaseUrl } from './target.js'

export interface ProxmoxCredentials {
  baseUrl: string
  username: string
  tokenId: string
  tokenSecret: string
}

export interface ProxmoxVersion {
  version: string
  release: string
  repoid: string
}

export interface ProxmoxNodeStatus { cpu?: number; uptime?: number; cpuinfo?: { model?: string; sockets?: number; cores?: number; cpus?: number }; memory?: { used?: number; total?: number; free?: number } }
export interface ProxmoxStorage { storage: string; type?: string; content?: string; active?: number; enabled?: number; used?: number; total?: number; avail?: number }
export interface ProxmoxNetworkInterface { iface: string; type?: string; active?: boolean | number; autostart?: boolean | number; bridge_ports?: string; bridge_vlan_aware?: boolean | number; address?: string; netmask?: string; gateway?: string; cidr?: string; comments?: string; method?: string; method6?: string; vlan_id?: number; vlan_raw_device?: string }
export type ProxmoxRrdTimeframe = 'hour' | 'day' | 'week' | 'month' | 'year'
export type ProxmoxGuestType = 'qemu' | 'lxc'
export interface ProxmoxRrdSample { time: number; cpu?: number; memused?: number; memtotal?: number; netin?: number; netout?: number }
export interface ProxmoxGuest { vmid: number; name?: string; status: string; cpu?: number; maxcpu?: number; mem?: number; maxmem?: number; disk?: number; maxdisk?: number; uptime?: number }
export interface ProxmoxTaskStatus { status: 'running' | 'stopped'; exitstatus?: string; type?: string; user?: string; starttime?: number; endtime?: number }
export interface ProxmoxTaskLogEntry { n: number; t: string }
export interface ProxmoxSnapshot { name: string; snaptime?: number; description?: string; vmstate?: boolean; parent?: string }
export interface ProxmoxBackup { volid: string; format?: string; size?: number; ctime?: number; vmid?: number; notes?: string; /** Recorded by Proxmox Backup Server only. */ verification?: { state?: string; upid?: string } }

export interface ProxmoxNode {
  node: string
  status: string
  cpu?: number
  maxcpu?: number
  mem?: number
  maxmem?: number
}

type FetchLike = typeof fetch

export class ProxmoxApiError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message)
    this.name = 'ProxmoxApiError'
  }
}


/** Process-wide back-pressure for Proxmox API calls across all owners and clients. */
class BoundedRequestSemaphore {
  private active = 0
  private readonly queue: Array<(release: () => void) => void> = []

  constructor(private readonly maxActive: number, private readonly maxQueued: number) {}

  private releaseHandle(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.queue.shift()
      if (next) next(this.releaseHandle())
      else this.active -= 1
    }
  }

  private acquire(): Promise<() => void> {
    if (this.active < this.maxActive) {
      this.active += 1
      return Promise.resolve(this.releaseHandle())
    }
    if (this.queue.length >= this.maxQueued) {
      return Promise.reject(new ProxmoxApiError('Trop de requêtes Proxmox simultanées. Réessaie plus tard.', 503))
    }
    return new Promise((resolve) => this.queue.push(resolve))
  }

  async acquireForRequest(): Promise<() => void> {
    return this.acquire()
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    const release = await this.acquire()
    try {
      return await operation()
    } finally {
      release()
    }
  }
}

const MAX_PROXMOX_RESPONSE_BYTES = 8 * 1024 * 1024

function isValidProxmoxNodeName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value) && value !== '.' && value !== '..'
}

const proxmoxResponseLeases = new WeakMap<Response, () => void>()

function releaseProxmoxResponseLease(response: Response): void {
  const release = proxmoxResponseLeases.get(response)
  if (!release) return
  proxmoxResponseLeases.delete(response)
  release()
}

async function readBoundedProxmoxJson<T>(response: Response): Promise<T> {
  try {
    const contentLength = response.headers.get('content-length')
    if (contentLength !== null) {
      if (!/^[0-9]+$/.test(contentLength)) {
        await response.body?.cancel().catch(() => undefined)
        throw new ProxmoxApiError('Taille de réponse Proxmox invalide.')
      }
      if (Number(contentLength) > MAX_PROXMOX_RESPONSE_BYTES) {
        await response.body?.cancel().catch(() => undefined)
        throw new ProxmoxApiError('Réponse Proxmox trop volumineuse.')
      }
    }
    if (!response.body) throw new ProxmoxApiError('Réponse JSON Proxmox invalide.')

    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    let oversized = false
    try {
      while (true) {
        const part = await reader.read()
        if (part.done) break
        total += part.value.byteLength
        if (total > MAX_PROXMOX_RESPONSE_BYTES) {
          oversized = true
          await reader.cancel().catch(() => undefined)
          break
        }
        chunks.push(part.value)
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined)
      if (error instanceof ProxmoxApiError) throw error
      throw new ProxmoxApiError('Réponse JSON Proxmox invalide.')
    }

    if (oversized) throw new ProxmoxApiError('Réponse Proxmox trop volumineuse.')

    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as T
    } catch {
      throw new ProxmoxApiError('Réponse JSON Proxmox invalide.')
    }
  } finally {
    releaseProxmoxResponseLease(response)
  }
}

const proxmoxRequestSemaphore = new BoundedRequestSemaphore(32, 128)

async function boundedProxmoxRequest(request: FetchLike, input: RequestInfo | URL, init: RequestInit, timeoutMs: number): Promise<Response> {
  const release = await proxmoxRequestSemaphore.acquireForRequest()
  let released = false
  const releaseOnce = () => {
    if (released) return
    released = true
    release()
  }
  try {
    const response = await request(input, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    if (!response.body || !response.ok) {
      await response.body?.cancel().catch(() => undefined)
      releaseOnce()
      return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers })
    }
    // The JSON reader or a body-discarding mutation releases this lease when done.
    proxmoxResponseLeases.set(response, releaseOnce)
    return response
  } catch (error) {
    releaseOnce()
    throw error
  }
}

export class ProxmoxClient {
  private readonly baseUrl: string
  private readonly authorization: string

  constructor(
    credentials: ProxmoxCredentials,
    private readonly request: FetchLike = fetch,
    private readonly timeoutMs = 8_000,
    allowedCidrs: string[] = [],
  ) {
    try {
      this.baseUrl = validateProxmoxBaseUrl(credentials.baseUrl, allowedCidrs)
    } catch (error) {
      if (error instanceof ProxmoxTargetError) throw new ProxmoxApiError(error.message)
      throw error
    }

    const safeParts = [credentials.username, credentials.tokenId, credentials.tokenSecret]
    if (safeParts.some((part) => !part || /[\r\n;]/.test(part))) {
      throw new ProxmoxApiError('Les identifiants API Proxmox sont invalides.')
    }

    this.authorization = `PVEAPIToken=${credentials.username}!${credentials.tokenId}=${credentials.tokenSecret}`
  }

  private async get<T>(path: string): Promise<T> {
    let response: Response
    try {
      response = await boundedProxmoxRequest(this.request, `${this.baseUrl}/api2/json${path}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: this.authorization,
        },
        redirect: 'error',
      }, this.timeoutMs)
    } catch (error) {
      if (error instanceof ProxmoxApiError) throw error
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new ProxmoxApiError('Le serveur Proxmox ne répond pas dans le délai imparti.')
      }
      throw new ProxmoxApiError('Connexion au serveur Proxmox impossible.')
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new ProxmoxApiError('Authentification refusée ou permissions API insuffisantes.', response.status)
      }
      throw new ProxmoxApiError(`Erreur renvoyée par Proxmox (HTTP ${response.status}).`, response.status)
    }

    let payload: { data?: T }
    try {
      payload = await readBoundedProxmoxJson<{ data?: T }>(response)
    } catch (error) {
      if (error instanceof ProxmoxApiError) throw error
      throw new ProxmoxApiError('Réponse JSON Proxmox invalide.')
    }
    if (payload.data === undefined) {
      throw new ProxmoxApiError('La réponse Proxmox ne contient pas de données.')
    }
    return payload.data
  }

  private async post<T>(path: string, form?: URLSearchParams): Promise<T> {
    let response: Response
    try {
      response = await boundedProxmoxRequest(this.request, `${this.baseUrl}/api2/json${path}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: this.authorization,
          ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        },
        ...(form ? { body: form.toString() } : {}),
        redirect: 'error',
      }, this.timeoutMs)
    } catch (error) {
      if (error instanceof ProxmoxApiError) throw error
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new ProxmoxApiError('Le serveur Proxmox ne répond pas dans le délai imparti.')
      }
      throw new ProxmoxApiError('Connexion au serveur Proxmox impossible.')
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new ProxmoxApiError('Authentification refusée ou permissions API insuffisantes.', response.status)
      }
      throw new ProxmoxApiError(`Erreur renvoyée par Proxmox (HTTP ${response.status}).`, response.status)
    }
    let payload: { data?: T }
    try { payload = await readBoundedProxmoxJson<{ data?: T }>(response) }
    catch (error) {
      if (error instanceof ProxmoxApiError) throw error
      throw new ProxmoxApiError('Réponse JSON Proxmox invalide.')
    }
    if (payload.data === undefined) throw new ProxmoxApiError('La réponse Proxmox ne contient pas de données.')
    return payload.data
  }

  private async put(path: string, form: URLSearchParams): Promise<void> {
    let response: Response
    try {
      response = await boundedProxmoxRequest(this.request, `${this.baseUrl}/api2/json${path}`, {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          Authorization: this.authorization,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        redirect: 'error',
      }, this.timeoutMs)
    } catch (error) {
      if (error instanceof ProxmoxApiError) throw error
      if (error instanceof Error && error.name === 'TimeoutError') throw new ProxmoxApiError('Le serveur Proxmox ne répond pas dans le délai imparti.')
      throw new ProxmoxApiError('Connexion au serveur Proxmox impossible.')
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new ProxmoxApiError('Authentification refusée ou permissions API insuffisantes.', response.status)
      throw new ProxmoxApiError(`Erreur renvoyée par Proxmox (HTTP ${response.status}).`, response.status)
    }
    // PUT callers do not need a response payload; discard it and release the request lease.
    try { await response.body?.cancel().catch(() => undefined) } finally { releaseProxmoxResponseLease(response) }
  }

  updateGuestConfig(node: string, guestType: ProxmoxGuestType, vmid: number, config: { name?: string; hostname?: string; cores?: number; memory?: number; onboot?: boolean }): Promise<void> {
    this.validateGuestTarget(node, guestType, vmid)
    const allowed = guestType === 'qemu' ? ['name', 'cores', 'memory', 'onboot'] : ['hostname', 'cores', 'memory', 'onboot']
    const entries = Object.entries(config).filter(([key, value]) => allowed.includes(key) && value !== undefined)
    if (!entries.length || entries.length !== Object.keys(config).filter(key => (config as Record<string, unknown>)[key] !== undefined).length ||
      (config.cores !== undefined && (!Number.isSafeInteger(config.cores) || config.cores < 1 || config.cores > 64)) ||
      (config.memory !== undefined && (!Number.isSafeInteger(config.memory) || config.memory < (guestType === 'qemu' ? 512 : 256) || config.memory > 1048576)) ||
      (config.name !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(config.name)) ||
      (config.hostname !== undefined && !/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(config.hostname)) ||
      (config.onboot !== undefined && typeof config.onboot !== 'boolean') ||
      (guestType === 'qemu' && config.hostname !== undefined) || (guestType === 'lxc' && config.name !== undefined)) {
      throw new ProxmoxApiError('Paramètres de configuration de machine invalides.')
    }
    const form = new URLSearchParams()
    for (const [key, value] of entries) form.set(key, String(value))
    return this.put('/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/config', form)
  }

  resizeGuestDisk(node: string, guestType: ProxmoxGuestType, vmid: number, disk: string, currentConfig: Record<string, unknown>, increaseGb: number): Promise<void> {
    this.validateGuestTarget(node, guestType, vmid)
    const allowed = guestType === 'qemu' ? /^(scsi|sata|virtio|ide)\d+$/ : /^(rootfs|mp\d+)$/
    const current = currentConfig[disk]
    if (!allowed.test(disk) || typeof current !== 'string' || current.length > 2048 ||
      /(?:^|,)media=cdrom(?:,|$)/.test(current) || !/(?:^|,)size=\d+(?:\.\d+)?[KMGTP]?(?:i?B)?(?:,|$)/i.test(current) ||
      !Number.isSafeInteger(increaseGb) || increaseGb < 1 || increaseGb > 2048) {
      throw new ProxmoxApiError('Disque existant ou augmentation de capacité invalide.')
    }
    const form = new URLSearchParams({ disk, size: '+' + increaseGb + 'G' })
    return this.put('/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/resize', form)
  }

  updateGuestNetworkConfig(node: string, guestType: ProxmoxGuestType, vmid: number, currentConfig: Record<string, unknown>, network: { interfaceName?: string; bridge: string; firewall: boolean; vlanTag?: number | null }): Promise<void> {
    this.validateGuestTarget(node, guestType, vmid)
    const interfaceName = network.interfaceName ?? 'net0'
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(network.bridge) || typeof network.firewall !== 'boolean' ||
      !/^net(?:[0-9]|[12][0-9]|3[01])$/.test(interfaceName) ||
      (network.vlanTag !== undefined && network.vlanTag !== null && (!Number.isSafeInteger(network.vlanTag) || network.vlanTag < 1 || network.vlanTag > 4094))) {
      throw new ProxmoxApiError('Paramètres réseau invalides.')
    }
    const current = currentConfig[interfaceName]
    if (typeof current !== 'string' || current.length > 2048 || /[\r\n]/.test(current)) {
      throw new ProxmoxApiError('Interface réseau introuvable ou invalide.')
    }
    const parts = current.split(',')
    const device = parts.shift()
    if (!device || !/^[A-Za-z0-9_:.-=]{1,128}$/.test(device)) throw new ProxmoxApiError('Modèle ou adresse MAC réseau invalide.')
    const options = new Map<string, string>()
    for (const part of parts) {
      const separator = part.indexOf('=')
      if (separator <= 0) continue
      const key = part.slice(0, separator)
      const value = part.slice(separator + 1)
      if (/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(key) && value.length <= 512) options.set(key, value)
    }
    options.set('bridge', network.bridge)
    if (network.firewall) options.set('firewall', '1')
    else options.delete('firewall')
    if (network.vlanTag === undefined || network.vlanTag === null) options.delete('tag')
    else options.set('tag', String(network.vlanTag))
    const value = [device, ...Array.from(options, ([key, item]) => key + '=' + item)].join(',')
    if (value.length > 2048) throw new ProxmoxApiError('Configuration réseau trop longue.')
    const form = new URLSearchParams({ [interfaceName]: value })
    return this.put('/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/config', form)
  }

  runGuestAction(node: string, guestType: ProxmoxGuestType, vmid: number, action: 'start' | 'shutdown' | 'reboot'): Promise<string> {
    if (!isValidProxmoxNodeName(node) || !Number.isSafeInteger(vmid) || vmid < 100 || !['qemu', 'lxc'].includes(guestType) || !['start', 'shutdown', 'reboot'].includes(action)) {
      throw new ProxmoxApiError('Identifiant ou action de machine Proxmox invalide.')
    }
    return this.post<string>('/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/status/' + action)
  }

  private validateGuestTarget(node: string, guestType: ProxmoxGuestType, vmid: number): void {
    if (!isValidProxmoxNodeName(node) || !Number.isSafeInteger(vmid) || vmid < 100 || !['qemu', 'lxc'].includes(guestType)) {
      throw new ProxmoxApiError('Identifiant de machine Proxmox invalide.')
    }
  }

  private validateSnapshotName(name: string): void {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(name) || name === 'current') {
      throw new ProxmoxApiError('Nom de snapshot Proxmox invalide.')
    }
  }

  getGuestSnapshots(node: string, guestType: ProxmoxGuestType, vmid: number): Promise<ProxmoxSnapshot[]> {
    this.validateGuestTarget(node, guestType, vmid)
    return this.get<ProxmoxSnapshot[]>('/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/snapshot')
  }

  createGuestSnapshot(node: string, guestType: ProxmoxGuestType, vmid: number, name: string, description?: string): Promise<string> {
    this.validateGuestTarget(node, guestType, vmid)
    this.validateSnapshotName(name)
    if (description !== undefined && (description.length > 255 || /[\r\n]/.test(description))) {
      throw new ProxmoxApiError('Description de snapshot invalide.')
    }
    const form = new URLSearchParams({ snapname: name })
    if (description) form.set('description', description)
    return this.post<string>('/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/snapshot', form)
  }

  rollbackGuestSnapshot(node: string, guestType: ProxmoxGuestType, vmid: number, name: string): Promise<string> {
    this.validateGuestTarget(node, guestType, vmid)
    this.validateSnapshotName(name)
    return this.post<string>('/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/snapshot/' + encodeURIComponent(name) + '/rollback')
  }

  async deleteGuestSnapshot(node: string, guestType: ProxmoxGuestType, vmid: number, name: string): Promise<string> {
    this.validateGuestTarget(node, guestType, vmid)
    this.validateSnapshotName(name)
    let response: Response
    const path = '/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/snapshot/' + encodeURIComponent(name)
    try {
      response = await boundedProxmoxRequest(this.request, this.baseUrl + '/api2/json' + path, {
        method: 'DELETE',
        headers: { Accept: 'application/json', Authorization: this.authorization },
        redirect: 'error',
      }, this.timeoutMs)
    } catch (error) {
      if (error instanceof ProxmoxApiError) throw error
      if (error instanceof Error && error.name === 'TimeoutError') throw new ProxmoxApiError('Le serveur Proxmox ne répond pas dans le délai imparti.')
      throw new ProxmoxApiError('Connexion au serveur Proxmox impossible.')
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new ProxmoxApiError('Authentification refusée ou permissions API insuffisantes.', response.status)
      throw new ProxmoxApiError(`Erreur renvoyée par Proxmox (HTTP ${response.status}).`, response.status)
    }
    let payload: { data?: string }
    try { payload = await readBoundedProxmoxJson<{ data?: string }>(response) }
    catch (error) {
      if (error instanceof ProxmoxApiError) throw error
      throw new ProxmoxApiError('Réponse JSON Proxmox invalide.')
    }
    if (typeof payload.data !== 'string') throw new ProxmoxApiError('La réponse Proxmox ne contient pas de données.')
    return payload.data
  }

  private validateStorageName(storage: string): void {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(storage)) {
      throw new ProxmoxApiError('Identifiant de stockage Proxmox invalide.')
    }
  }

  getGuestBackups(node: string, guestType: ProxmoxGuestType, vmid: number, storage: string): Promise<ProxmoxBackup[]> {
    this.validateGuestTarget(node, guestType, vmid)
    this.validateStorageName(storage)
    const query = new URLSearchParams({ content: 'backup', vmid: String(vmid) })
    return this.get<ProxmoxBackup[]>('/nodes/' + encodeURIComponent(node) + '/storage/' + encodeURIComponent(storage) + '/content?' + query.toString())
  }

  createGuestBackup(node: string, guestType: ProxmoxGuestType, vmid: number, storage: string): Promise<string> {
    this.validateGuestTarget(node, guestType, vmid)
    this.validateStorageName(storage)
    const form = new URLSearchParams({ vmid: String(vmid), mode: 'snapshot', storage, compress: 'zstd' })
    return this.post<string>('/nodes/' + encodeURIComponent(node) + '/vzdump', form)
  }

  restoreGuestBackup(node: string, guestType: ProxmoxGuestType, archive: string, targetVmid: number): Promise<string> {
    if (!isValidProxmoxNodeName(node) || !['qemu', 'lxc'].includes(guestType) || !Number.isSafeInteger(targetVmid) || targetVmid < 100) {
      throw new ProxmoxApiError('Paramètres de restauration Proxmox invalides.')
    }
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63}):backup\/vzdump-(qemu|lxc)-([0-9]{1,10})-[0-9_:-]{8,32}\.(?:vma|tar)(?:\.(?:zst|gz|lzo))?$/.exec(archive)
    if (!match || match[2] !== guestType || Number(match[3]) === targetVmid) {
      throw new ProxmoxApiError('Archive de sauvegarde invalide ou incompatible avec la machine cible.')
    }
    const form = new URLSearchParams({ vmid: String(targetVmid), archive, unique: '1' })
    return this.post<string>('/nodes/' + encodeURIComponent(node) + '/' + guestType, form)
  }

  getTaskStatus(node: string, upid: string): Promise<ProxmoxTaskStatus> {
    if (!isValidProxmoxNodeName(node) || !/^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(upid)) {
      throw new ProxmoxApiError('Identifiant de tâche Proxmox invalide.')
    }
    return this.get<ProxmoxTaskStatus>('/nodes/' + encodeURIComponent(node) + '/tasks/' + encodeURIComponent(upid) + '/status')
  }

  getTaskLog(node: string, upid: string, start = 0, limit = 200): Promise<ProxmoxTaskLogEntry[]> {
    if (!isValidProxmoxNodeName(node) || !/^UPID:[A-Za-z0-9._:@-]{1,240}$/.test(upid) || !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new ProxmoxApiError('Paramètres de journal de tâche invalides.')
    }
    const query = new URLSearchParams({ start: String(start), limit: String(limit) })
    return this.get<ProxmoxTaskLogEntry[]>('/nodes/' + encodeURIComponent(node) + '/tasks/' + encodeURIComponent(upid) + '/log?' + query.toString())
  }

  getVersion(): Promise<ProxmoxVersion> {
    return this.get<ProxmoxVersion>('/version')
  }

  getNodes(): Promise<ProxmoxNode[]> {
    return this.get<ProxmoxNode[]>('/nodes')
  }

  getNodeStatus(node: string): Promise<ProxmoxNodeStatus> {
    if (!isValidProxmoxNodeName(node)) throw new ProxmoxApiError('Identifiant de nœud Proxmox invalide.')
    return this.get<ProxmoxNodeStatus>('/nodes/' + encodeURIComponent(node) + '/status')
  }

  getNodeQemu(node: string): Promise<ProxmoxGuest[]> {
    if (!isValidProxmoxNodeName(node)) throw new ProxmoxApiError('Identifiant de nœud Proxmox invalide.')
    return this.get<ProxmoxGuest[]>('/nodes/' + encodeURIComponent(node) + '/qemu')
  }

  getNodeLxc(node: string): Promise<ProxmoxGuest[]> {
    if (!isValidProxmoxNodeName(node)) throw new ProxmoxApiError('Identifiant de nœud Proxmox invalide.')
    return this.get<ProxmoxGuest[]>('/nodes/' + encodeURIComponent(node) + '/lxc')
  }

  getNodeStorage(node: string): Promise<ProxmoxStorage[]> {
    if (!isValidProxmoxNodeName(node)) throw new ProxmoxApiError('Identifiant de nœud Proxmox invalide.')
    return this.get<ProxmoxStorage[]>('/nodes/' + encodeURIComponent(node) + '/storage')
  }

  getNodeNetwork(node: string): Promise<ProxmoxNetworkInterface[]> {
    if (!isValidProxmoxNodeName(node)) throw new ProxmoxApiError('Identifiant de nœud Proxmox invalide.')
    return this.get<ProxmoxNetworkInterface[]>('/nodes/' + encodeURIComponent(node) + '/network')
  }

  getNodeRrdData(node: string, timeframe: ProxmoxRrdTimeframe): Promise<ProxmoxRrdSample[]> {
    if (!isValidProxmoxNodeName(node)) throw new ProxmoxApiError('Identifiant de nœud Proxmox invalide.')
    if (!['hour', 'day', 'week', 'month', 'year'].includes(timeframe)) throw new ProxmoxApiError('Période de métriques Proxmox invalide.')
    const query = new URLSearchParams({ timeframe, cf: 'AVERAGE' })
    return this.get<ProxmoxRrdSample[]>('/nodes/' + encodeURIComponent(node) + '/rrddata?' + query.toString())
  }
  getGuestConfig(node: string, guestType: ProxmoxGuestType, vmid: number): Promise<Record<string, unknown>> {
    if (!isValidProxmoxNodeName(node) || !Number.isSafeInteger(vmid) || vmid < 100 || !['qemu', 'lxc'].includes(guestType)) {
      throw new ProxmoxApiError('Identifiant de machine Proxmox invalide.')
    }
    return this.get<Record<string, unknown>>('/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/config')
  }

  getGuestRrdData(node: string, guestType: ProxmoxGuestType, vmid: number, timeframe: ProxmoxRrdTimeframe): Promise<ProxmoxRrdSample[]> {
    if (!isValidProxmoxNodeName(node) || !['qemu', 'lxc'].includes(guestType) || !Number.isSafeInteger(vmid) || vmid < 100) {
      throw new ProxmoxApiError('Identifiant de machine Proxmox invalide.')
    }
    if (!['hour', 'day', 'week', 'month', 'year'].includes(timeframe)) throw new ProxmoxApiError('Période de métriques Proxmox invalide.')
    const query = new URLSearchParams({ timeframe, cf: 'AVERAGE' })
    return this.get<ProxmoxRrdSample[]>('/nodes/' + encodeURIComponent(node) + '/' + guestType + '/' + vmid + '/rrddata?' + query.toString())
  }


  getStorageContent(node: string, storage: string, content: 'iso' | 'vztmpl'): Promise<Array<{ volid: string; format?: string; size?: number }>> {
    if (!isValidProxmoxNodeName(node) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(storage) || !['iso', 'vztmpl'].includes(content)) {
      throw new ProxmoxApiError('Paramètres de stockage Proxmox invalides.')
    }
    const query = new URLSearchParams({ content })
    return this.get<Array<{ volid: string; format?: string; size?: number }>>('/nodes/' + encodeURIComponent(node) + '/storage/' + encodeURIComponent(storage) + '/content?' + query.toString())
  }

  createQemu(node: string, config: { vmid: number; name: string; cores: number; memory: number; diskStorage: string; diskSizeGb: number; bridge: string; iso?: string }): Promise<string> {
    if (!isValidProxmoxNodeName(node) || !Number.isSafeInteger(config.vmid) || config.vmid < 100 ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(config.name) || !Number.isSafeInteger(config.cores) || config.cores < 1 || config.cores > 64 ||
      !Number.isSafeInteger(config.memory) || config.memory < 512 || config.memory > 1048576 ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(config.diskStorage) || !Number.isSafeInteger(config.diskSizeGb) || config.diskSizeGb < 8 || config.diskSizeGb > 4096 ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(config.bridge) || (config.iso !== undefined && (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:iso\/[A-Za-z0-9][A-Za-z0-9._+-]{0,180}\.iso$/i.test(config.iso) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(config.iso)))) {
      throw new ProxmoxApiError('Paramètres de création de VM invalides.')
    }
    const form = new URLSearchParams({
      vmid: String(config.vmid), name: config.name, cores: String(config.cores), sockets: '1',
      memory: String(config.memory), ostype: 'l26', scsihw: 'virtio-scsi-pci',
      scsi0: config.diskStorage + ':' + config.diskSizeGb, net0: 'virtio,bridge=' + config.bridge,
      agent: '1', onboot: '0', boot: config.iso ? 'order=ide2;scsi0' : 'order=scsi0',
    })
    if (config.iso) form.set('ide2', config.iso + ',media=cdrom')
    return this.post<string>('/nodes/' + encodeURIComponent(node) + '/qemu', form)
  }

  createLxc(node: string, config: { vmid: number; hostname: string; cores: number; memory: number; template: string; rootfsStorage: string; diskSizeGb: number; bridge: string }): Promise<string> {
    const templateMatch = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63}):vztmpl\/[A-Za-z0-9._+/-]{1,220}\.tar\.(?:gz|zst|xz)$/.exec(config.template)
    if (!isValidProxmoxNodeName(node) || !Number.isSafeInteger(config.vmid) || config.vmid < 100 ||
      !/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(config.hostname) || !Number.isSafeInteger(config.cores) || config.cores < 1 || config.cores > 64 ||
      !Number.isSafeInteger(config.memory) || config.memory < 256 || config.memory > 1048576 || !templateMatch || /(?:^|\/)\.{1,2}(?:\/|$)/.test(config.template) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(config.rootfsStorage) || !Number.isSafeInteger(config.diskSizeGb) || config.diskSizeGb < 2 || config.diskSizeGb > 4096 ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(config.bridge)) {
      throw new ProxmoxApiError('Paramètres de création de conteneur invalides.')
    }
    const form = new URLSearchParams({
      vmid: String(config.vmid), hostname: config.hostname, cores: String(config.cores), memory: String(config.memory),
      ostemplate: config.template, rootfs: config.rootfsStorage + ':' + config.diskSizeGb,
      net0: 'name=eth0,bridge=' + config.bridge + ',ip=dhcp', unprivileged: '1', start: '0',
      onboot: '0',
    })
    return this.post<string>('/nodes/' + encodeURIComponent(node) + '/lxc', form)
  }

}
