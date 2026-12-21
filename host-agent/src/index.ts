import { startAgentServer } from './server.js'

const socketPath = process.env.HOST_AGENT_SOCKET_PATH ?? '/run/proxos-network-agent/agent.sock'
if (!socketPath.startsWith('/') || socketPath.includes('\0') || socketPath.length > 100) {
  throw new Error('HOST_AGENT_SOCKET_PATH must be a short absolute Unix socket path.')
}

const server = await startAgentServer(socketPath)
const stop = () => server.close(() => process.exit(0))
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
