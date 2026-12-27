import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { chmod } from 'node:fs/promises'
import { NetworkManagerReader, type HostNetworkStatus } from './network-manager.js'
import { NetworkManagerRouteReader, type ProtectedRouteSnapshot } from './network-manager-routes.js'
import { validateHostWireGuardProfileWithLiveManagementRoutes } from './wireguard-profile.js'

const MAX_CONNECTIONS = 8

interface AgentRequest {
  method?: string
  url?: string
  headers?: Record<string, string | string[] | undefined>
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>
}
interface AgentResponse {
  statusCode: number
  setHeader(name: string, value: string): unknown
  end(value?: string): unknown
}

export async function handleAgentRequest(
  request: AgentRequest,
  response: AgentResponse,
  reader: Pick<NetworkManagerReader, 'readStatus'> & Partial<Pick<NetworkManagerReader, 'scanWifi' | 'readVpnStatus'>>,
  wifiScanEnabled = false,
  routeReader: Pick<NetworkManagerRouteReader, 'readProtectedRoutes'> = new NetworkManagerRouteReader(),
): Promise<void> {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Connection', 'close')
  const hasBody = Boolean(request.headers?.['transfer-encoding'])
    || Boolean(request.headers?.['content-length'] && request.headers['content-length'] !== '0')
  const isPreflight = request.method === 'POST' && request.url === '/v1/wireguard/preflight'
  if (hasBody && !isPreflight || isPreflight && (
    request.headers?.['transfer-encoding'] !== undefined
    || typeof request.headers?.['content-length'] !== 'string'
    || !/^[1-9][0-9]{0,4}$/.test(request.headers['content-length'])
    || Number(request.headers['content-length']) > 16 * 1024
  )) {
    response.statusCode = 400
    response.end(JSON.stringify({ error: 'Corps de requête invalide.' }))
    return
  }
  if (isPreflight) {
    const iterator = request[Symbol.asyncIterator]
    if (!iterator) {
      response.statusCode = 400
      response.end(JSON.stringify({ error: 'Corps de requête invalide.' }))
      return
    }
    try {
      const chunks: Uint8Array[] = []
      let size = 0
      const stream = iterator.call(request)
      while (true) {
        const next = await stream.next()
        if (next.done) break
        size += next.value.byteLength
        if (size > 16 * 1024) throw new Error('body-too-large')
        chunks.push(next.value)
      }
      if (size !== Number(request.headers?.['content-length'])) throw new Error('body-size-mismatch')
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
      const result = await validateHostWireGuardProfileWithLiveManagementRoutes(body, routeReader)
      response.statusCode = result.success ? 200 : 422
      response.end(JSON.stringify(result))
    } catch {
      response.statusCode = 400
      response.end(JSON.stringify({ error: 'Prévalidation WireGuard invalide ou indisponible.' }))
    }
    return
  }
  if (request.method !== 'GET') {
    response.statusCode = 405
    response.end(JSON.stringify({ error: 'Endpoint indisponible.' }))
    return
  }
  if (request.url === '/v1/vpn/status' && reader.readVpnStatus) {
    void reader.readVpnStatus().then((result) => {
      response.statusCode = 200
      response.end(JSON.stringify(result))
    }).catch(() => {
      response.statusCode = 503
      response.end(JSON.stringify({ error: 'État VPN hôte indisponible.' }))
    })
    return
  }
  if (request.url === '/v1/routes') {
    void routeReader.readProtectedRoutes().then((snapshot: ProtectedRouteSnapshot) => {
      response.statusCode = snapshot.available ? 200 : 503
      response.end(JSON.stringify(snapshot))
    }).catch(() => {
      response.statusCode = 503
      response.end(JSON.stringify({ error: 'Routes réseau hôte indisponibles.' }))
    })
    return
  }
  if (request.url === '/v1/status') {
    void reader.readStatus().then((status: HostNetworkStatus) => {
      response.statusCode = 200
      response.end(JSON.stringify(status))
    }).catch(() => {
      response.statusCode = 503
      response.end(JSON.stringify({ error: 'État réseau hôte indisponible.' }))
    })
    return
  }
  let parsedUrl: URL
  try { parsedUrl = new URL(request.url ?? '', 'http://localhost') } catch {
    response.statusCode = 404
    response.end(JSON.stringify({ error: 'Endpoint indisponible.' }))
    return
  }
  if (parsedUrl.pathname !== '/v1/wifi/scan' || [...parsedUrl.searchParams.keys()].some((key) => key !== 'interface')
    || parsedUrl.searchParams.getAll('interface').length !== 1 || !wifiScanEnabled || !reader.scanWifi) {
    response.statusCode = 404
    response.end(JSON.stringify({ error: 'Endpoint indisponible.' }))
    return
  }
  const interfaceName = parsedUrl.searchParams.get('interface') ?? ''
  if (!/^[A-Za-z0-9_.:-]{1,15}$/.test(interfaceName)) {
    response.statusCode = 400
    response.end(JSON.stringify({ error: 'Interface Wi-Fi invalide.' }))
    return
  }
  void reader.scanWifi(interfaceName).then((result) => {
    response.statusCode = 200
    response.end(JSON.stringify(result))
  }).catch((error: unknown) => {
    const code = error instanceof Error ? error.message : ''
    response.statusCode = code === 'scan-rate-limited' ? 429 : code === 'invalid-interface' ? 400 : 503
    response.end(JSON.stringify({ error: code === 'scan-rate-limited' ? 'Un scan récent est déjà disponible. Réessaie dans 30 secondes.' : 'Scan Wi-Fi indisponible.' }))
  })
}

export async function startAgentServer(
  socketPath: string,
  reader = new NetworkManagerReader(),
  wifiScanEnabled = process.env.HOST_AGENT_WIFI_SCAN_ENABLED === 'true',
): Promise<Server> {
  const routeReader = new NetworkManagerRouteReader()
  const server = createServer({ maxHeaderSize: 4 * 1024 }, (request, response) => { void handleAgentRequest(request, response, reader, wifiScanEnabled, routeReader) })
  server.maxConnections = MAX_CONNECTIONS
  server.maxHeadersCount = 8
  server.maxRequestsPerSocket = 1
  server.headersTimeout = 2_000
  server.requestTimeout = 2_000
  server.keepAliveTimeout = 1
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })
  try {
    await chmod(socketPath, 0o660)
  } catch (error) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    throw error
  }
  return server
}
