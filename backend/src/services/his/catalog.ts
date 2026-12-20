export type HisRisk = 'low' | 'moderate' | 'high' | 'destructive'
export type HisMode = 'prompt' | 'keep' | 'run' | 'cleanup' | 'remove' | 'skip'

export interface HisService {
  id: string
  name: string
  description: string
  kind: 'ct' | 'vm' | 'host' | 'embedded' | 'dynamic'
  guestId?: number
  configKey: string
  defaultMode: HisMode | boolean
  configurable: boolean
  risk: HisRisk
  operations: Array<'status' | 'install' | 'update' | 'reconfigure' | 'remove'>
  execution: 'catalog-only'
}

// Source of truth: kstor4u/HIS core/00-config.sh, core/04-answers-schema.sh,
// MANIFEST and the corresponding CT/VM modules. HIS modes are not booleans:
// Blank means HIS asks for a choice; defaults below follow config/schema exactly.
// This catalogue is descriptive only; no operation can be submitted yet.
export const hisServices: HisService[] = [
  { id: 'swag', name: 'SWAG', description: 'Reverse proxy HTTPS et certificats TLS.', kind: 'ct', guestId: 101, configKey: 'ENABLE_SWAG', defaultMode: 'prompt', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'docker', name: 'Docker', description: 'VM des applications conteneurisées (Nextcloud, Sync-in, Immich, Home Assistant, Jellyfin…).', kind: 'vm', guestId: 103, configKey: 'ENABLE_DOCKER', defaultMode: 'prompt', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'files', name: 'Files', description: 'VM de stockage partagé, Samba et Webmin.', kind: 'vm', guestId: 104, configKey: 'ENABLE_FILES', defaultMode: 'prompt', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'xmrig', name: 'XMRig', description: 'CT de minage Monero avec optimisation CPU côté hôte.', kind: 'ct', guestId: 105, configKey: 'ENABLE_XMRIG', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'wireguard', name: 'WireGuard', description: 'CT VPN WireGuard avec profils réseau et option Tor.', kind: 'ct', guestId: 106, configKey: 'ENABLE_WIREGUARD', defaultMode: 'prompt', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'node', name: 'Node', description: 'CT Node.js et MongoDB pour applications web.', kind: 'ct', guestId: 107, configKey: 'ENABLE_NODE', defaultMode: 'skip', configurable: true, risk: 'moderate', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'mail', name: 'Mail', description: 'CT serveur de messagerie autonome.', kind: 'ct', guestId: 108, configKey: 'ENABLE_MAIL', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'dns', name: 'DNS', description: 'CT AdGuard Home et résolution DNS locale.', kind: 'ct', guestId: 109, configKey: 'ENABLE_DNS', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'monitor', name: 'Monitor', description: 'CT Uptime Kuma, ntfy et Homepage (selon options).', kind: 'ct', guestId: 110, configKey: 'ENABLE_MONITOR', defaultMode: 'skip', configurable: true, risk: 'moderate', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'ai', name: 'AI', description: 'CT Ollama, Open WebUI et OCR ; nécessite une prévalidation RAM/GPU.', kind: 'ct', guestId: 111, configKey: 'ENABLE_AI', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'auth', name: 'Authelia', description: 'CT SSO et authentification centralisée devant SWAG.', kind: 'ct', guestId: 112, configKey: 'ENABLE_AUTH', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'maps', name: 'Maps', description: 'VM Headway / OpenStreetMap ; construction longue et ressources importantes.', kind: 'vm', guestId: 113, configKey: 'ENABLE_MAPS', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'proxui', name: 'ProxUI', description: 'CT interface centrale de gestion du homelab.', kind: 'ct', guestId: 114, configKey: 'ENABLE_PROXUI', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'reconfigure'], execution: 'catalog-only' },
  { id: 'crowdsec', name: 'CrowdSec', description: 'Protection anti-bruteforce et détection de scans intégrée à SWAG.', kind: 'embedded', guestId: 101, configKey: 'ENABLE_CROWDSEC', defaultMode: false, configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'portal', name: 'Portail', description: 'Page d’accueil des services, hébergée avec SWAG ; activée par défaut.', kind: 'embedded', guestId: 101, configKey: 'ENABLE_PORTAL', defaultMode: true, configurable: true, risk: 'moderate', operations: ['status', 'reconfigure'], execution: 'catalog-only' },
  { id: 'arr', name: 'ARR', description: 'Sonarr, Radarr, Prowlarr et qBittorrent dans la VM Docker.', kind: 'embedded', guestId: 103, configKey: 'ENABLE_ARR', defaultMode: false, configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'webapps', name: 'Applications web', description: 'CT dynamiques Node.js/MongoDB, identifiants attribués à la demande.', kind: 'dynamic', configKey: 'WEBAPP_LIST', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'update', 'reconfigure', 'remove'], execution: 'catalog-only' },
]

