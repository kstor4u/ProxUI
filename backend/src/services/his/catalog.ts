export type HisRisk = 'low' | 'moderate' | 'high' | 'destructive'

export interface HisService {
  id: string
  name: string
  description: string
  kind: 'ct' | 'vm' | 'host'
  guestId?: number
  defaultEnabled: boolean
  configurable: boolean
  risk: HisRisk
  operations: Array<'status' | 'install' | 'update' | 'reconfigure' | 'remove'>
  execution: 'catalog-only'
}

// Keep identifiers aligned with HIS ENABLE_* flags and guest IDs.
// This catalogue is intentionally non-executable: the future agent protocol
// must validate each operation and its typed parameters independently.
export const hisServices: HisService[] = [
  { id: 'swag', name: 'SWAG', description: 'Reverse proxy HTTPS et certificats TLS.', kind: 'ct', guestId: 101, defaultEnabled: true, configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure'], execution: 'catalog-only' },
  { id: 'docker', name: 'Docker', description: 'Hôte des applications conteneurisées.', kind: 'vm', guestId: 103, defaultEnabled: true, configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure'], execution: 'catalog-only' },
  { id: 'files', name: 'Files', description: 'Stockage partagé et services de fichiers.', kind: 'vm', guestId: 104, defaultEnabled: true, configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure'], execution: 'catalog-only' },
  { id: 'wireguard', name: 'WireGuard', description: 'Accès VPN au réseau privé.', kind: 'ct', guestId: 106, defaultEnabled: false, configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure'], execution: 'catalog-only' },
  { id: 'node', name: 'Node', description: 'Runtime Node.js et base MongoDB.', kind: 'ct', guestId: 107, defaultEnabled: false, configurable: true, risk: 'moderate', operations: ['status', 'install', 'update', 'reconfigure'], execution: 'catalog-only' },
  { id: 'mail', name: 'Mail', description: 'Services de messagerie.', kind: 'ct', guestId: 108, defaultEnabled: false, configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure'], execution: 'catalog-only' },
  { id: 'dns', name: 'DNS', description: 'AdGuard Home et résolution DNS locale.', kind: 'ct', guestId: 109, defaultEnabled: false, configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure'], execution: 'catalog-only' },
  { id: 'monitor', name: 'Monitor', description: 'Disponibilité, notifications et tableau de bord.', kind: 'ct', guestId: 110, defaultEnabled: false, configurable: true, risk: 'moderate', operations: ['status', 'install', 'update', 'reconfigure'], execution: 'catalog-only' },
  { id: 'ai', name: 'AI', description: 'Services IA locaux et traitement documentaire.', kind: 'ct', guestId: 111, defaultEnabled: false, configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure'], execution: 'catalog-only' },
  { id: 'proxui', name: 'ProxUI', description: 'Interface centrale de gestion du homelab.', kind: 'ct', guestId: 114, defaultEnabled: false, configurable: true, risk: 'high', operations: ['status', 'update', 'reconfigure'], execution: 'catalog-only' },
]
