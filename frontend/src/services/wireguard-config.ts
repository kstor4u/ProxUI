export interface ImportedWireGuardPreflight {
  addresses: string[]
  peerPublicKey: string
  endpointHost: string
  endpointPort: string
  allowedIps: string[]
  keepalive: string
}

const MAX_CONFIG_BYTES = 16 * 1024
const KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/

function isWireGuardKey(value: string): boolean {
  if (!KEY_PATTERN.test(value)) return false
  try { return atob(value).length === 32 && btoa(atob(value)) === value } catch { return false }
}

function parseList(value: string): string[] {
  const values = value.split(',').map(item => item.trim())
  if (values.length < 1 || values.length > 32 || values.some(item => !item || item.length > 64)) {
    throw new Error('wireguard-config-invalid')
  }
  return values
}

function parseEndpoint(value: string): { host: string; port: string } {
  let host = ''
  let portText = ''
  if (value.startsWith('[')) {
    const match = /^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/.exec(value)
    if (!match) throw new Error('wireguard-config-invalid')
    host = match[1]!
    portText = match[2]!
  } else {
    const separator = value.lastIndexOf(':')
    if (separator < 1) throw new Error('wireguard-config-invalid')
    host = value.slice(0, separator)
    portText = value.slice(separator + 1)
    if (host.includes(':')) throw new Error('wireguard-config-invalid')
  }
  if (host.length > 253 || !/^[A-Za-z0-9.-]+$/.test(host) && !/^[0-9A-Fa-f:.]+$/.test(host)) {
    throw new Error('wireguard-config-invalid')
  }
  const port = Number(portText)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('wireguard-config-invalid')
  return { host, port: String(port) }
}

/**
 * Read a client .conf locally and extract only public, non-secret fields for
 * route preflight. PrivateKey and PresharedKey are validated as present/allowed
 * directives but are never returned or sent to the backend.
 */
export function parseWireGuardClientConfig(source: string): ImportedWireGuardPreflight {
  if (typeof source !== 'string' || new TextEncoder().encode(source).byteLength > MAX_CONFIG_BYTES) {
    throw new Error('wireguard-config-invalid')
  }
  const sections = new Map<string, Map<string, string>>()
  let current: Map<string, string> | undefined
  for (const rawLine of source.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const section = /^\[([A-Za-z]+)\]$/.exec(line)
    if (section) {
      const name = section[1]!
      if ((name !== 'Interface' && name !== 'Peer') || sections.has(name)) throw new Error('wireguard-config-invalid')
      current = new Map()
      sections.set(name, current)
      continue
    }
    if (!current) throw new Error('wireguard-config-invalid')
    const separator = line.indexOf('=')
    if (separator < 1) throw new Error('wireguard-config-invalid')
    const key = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (!value || current.has(key)) throw new Error('wireguard-config-invalid')
    current.set(key, value)
  }

  const iface = sections.get('Interface')
  const peer = sections.get('Peer')
  if (!iface || !peer || sections.size !== 2) throw new Error('wireguard-config-invalid')
  const interfaceAllowed = new Set(['PrivateKey', 'Address', 'DNS', 'MTU'])
  const peerAllowed = new Set(['PublicKey', 'PresharedKey', 'Endpoint', 'AllowedIPs', 'PersistentKeepalive'])
  if ([...iface.keys()].some(key => !interfaceAllowed.has(key))
    || [...peer.keys()].some(key => !peerAllowed.has(key))) throw new Error('wireguard-config-invalid')

  const privateKey = iface.get('PrivateKey')
  const publicKey = peer.get('PublicKey')
  if (!privateKey || !isWireGuardKey(privateKey)
    || !publicKey || !isWireGuardKey(publicKey)
    || (peer.has('PresharedKey') && !isWireGuardKey(peer.get('PresharedKey')!))) {
    throw new Error('wireguard-config-invalid')
  }
  const addresses = parseList(iface.get('Address') ?? '')
  const allowedIps = parseList(peer.get('AllowedIPs') ?? '')
  const endpoint = parseEndpoint(peer.get('Endpoint') ?? '')
  const keepaliveValue = peer.get('PersistentKeepalive') ?? ''
  if (keepaliveValue && (!/^\d{1,3}$/.test(keepaliveValue) || Number(keepaliveValue) > 120)) {
    throw new Error('wireguard-config-invalid')
  }
  if (iface.has('DNS') && iface.get('DNS')!.length > 256) throw new Error('wireguard-config-invalid')
  if (iface.has('MTU') && (!/^\d{3,4}$/.test(iface.get('MTU')!) || Number(iface.get('MTU')) < 576 || Number(iface.get('MTU')) > 9000)) {
    throw new Error('wireguard-config-invalid')
  }
  return {
    addresses,
    peerPublicKey: publicKey,
    endpointHost: endpoint.host,
    endpointPort: endpoint.port,
    allowedIps,
    keepalive: keepaliveValue,
  }
}
