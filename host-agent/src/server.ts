import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { chmod } from 'node:fs/promises'
import { NetworkManagerReader, type HostNetworkStatus } from './network-manager.js'

const MAX_CONNECTIONS = 8

interface AgentRequest { method?: string; url?: string; headers?: Record<string, string | string[] | undefined> }
interface AgentResponse {
  statusCode: number
  setHeader(name: string, value: string): unknown
  end(value?: string): unknown
}

export function handleAgentRequest(
  request: AgentRequest,
  response: AgentResponse,
  reader: Pick<NetworkManagerReader, 'readStatus'>,
): void {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Connection', 'close')
  if (request.headers?.['transfer-encoding'] || request.headers?.['content-length'] && request.headers['content-length'] !== '0') {
    response.statusCode = 400
    response.end(JSON.stringify({ error: 'Corps de requête interdit.' }))
    return
  }
  if (request.method !== 'GET' || request.url !== '/v1/status') {
    response.statusCode = request.method === 'GET' ? 404 : 405
    response.end(JSON.stringify({ error: 'Endpoint indisponible.' }))
    return
  }

  void reader.readStatus().then((status: HostNetworkStatus) => {
    response.statusCode = 200
    response.end(JSON.stringify(status))
  }).catch(() => {
    response.statusCode = 503
    response.end(JSON.stringify({ error: 'État réseau hôte indisponible.' }))
  })
}

export async function startAgentServer(
  socketPath: string,
  reader = new NetworkManagerReader(),
): Promise<Server> {
  const server = createServer({ maxHeaderSize: 4 * 1024 }, (request, response) => handleAgentRequest(request, response, reader))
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
