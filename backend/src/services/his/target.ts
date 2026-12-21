import { isIP } from 'node:net'
import { isValidIpv4Cidr } from '../proxmox/target.js'

function ipv4Number(address: string): number | null {
  if (isIP(address) !== 4) return null
  return address.split('.').map(Number).reduce((value, octet) => value * 256 + octet, 0) >>> 0
}

function inCidr(address: number, cidr: string): boolean {
  const [networkText, prefixText] = cidr.split('/')
  const network = ipv4Number(networkText)
  const prefix = prefixText === undefined ? 32 : Number(prefixText)
  if (network === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  return ((address & mask) >>> 0) === ((network & mask) >>> 0)
}

export class HisAgentTargetError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HisAgentTargetError'
  }
}

export function validateHisAgentBaseUrl(value: string, allowedCidrs: string[]): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new HisAgentTargetError('URL de l’agent HIS invalide.')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      (url.pathname !== '/' && url.pathname !== '') || url.port !== '9443') {
    throw new HisAgentTargetError('L’agent HIS exige HTTPS sur le port 9443, sans identifiants ni chemin.')
  }
  const address = ipv4Number(url.hostname)
  if (address === null) {
    throw new HisAgentTargetError('L’agent HIS doit être désigné par une adresse IPv4 littérale.')
  }
  const blocked = ['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4', '240.0.0.0/4']
  if (blocked.some((range) => inCidr(address, range))) {
    throw new HisAgentTargetError('Cette adresse de l’agent HIS est réservée ou non routable.')
  }
  if (allowedCidrs.length === 0 || !allowedCidrs.every(isValidIpv4Cidr) ||
      !allowedCidrs.some((range) => inCidr(address, range))) {
    throw new HisAgentTargetError('L’adresse de l’agent HIS doit appartenir à HIS_AGENT_ALLOWED_CIDRS.')
  }
  return url.origin
}
