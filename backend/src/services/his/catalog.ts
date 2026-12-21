export type HisRisk = 'low' | 'moderate' | 'high' | 'destructive'
export type HisMode = 'prompt' | 'keep' | 'run' | 'cleanup' | 'remove' | 'skip'

export type HisServiceCategory = 'network' | 'platform' | 'storage' | 'security' | 'monitoring' | 'compute' | 'communication' | 'media' | 'productivity'
export type HisResourceDemand = 'low' | 'moderate' | 'high' | 'variable'
export type HisNetworkExposure = 'internal' | 'vpn' | 'public' | 'embedded' | 'variable'

export interface HisService {
  category: HisServiceCategory
  tags: string[]
  prerequisites: string[]
  resourceDemand: HisResourceDemand
  networkExposure: HisNetworkExposure
  dataAccess: string[]
  reviewNotes: string[]
  backupTarget: 'guest' | 'parent-guest' | 'dynamic-guest'
  backupScope: string[]
  restoreNotes: string[]
  accessConfigKeys: string[]
  accessNotes: string[]
  id: string
  name: string
  description: string
  kind: 'ct' | 'vm' | 'host' | 'embedded' | 'dynamic'
  guestId?: number
  configKey?: string
  configSource?: 'answers-schema' | 'runtime-registry'
  defaultMode: HisMode | boolean
  configurable: boolean
  risk: HisRisk
  operations: Array<'status' | 'install' | 'reconfigure' | 'remove'>
  execution: 'catalog-only'
}

// Source of truth: installer/core/00-config.sh, installer/core/04-answers-schema.sh,
// MANIFEST and the corresponding CT/VM modules. HIS modes are not booleans:
// "prompt" represents an intentionally empty installer default (interactive choice).
// The catalogue is descriptive only; no operation can be submitted yet.
const baseHisServices: Omit<HisService, 'category' | 'tags' | 'prerequisites' | 'resourceDemand' | 'networkExposure' | 'dataAccess' | 'reviewNotes' | 'backupTarget' | 'backupScope' | 'restoreNotes' | 'accessConfigKeys' | 'accessNotes'>[] = [
  { id: 'swag', name: 'SWAG', description: 'Reverse proxy HTTPS et certificats TLS.', kind: 'ct', guestId: 101, configKey: 'ENABLE_SWAG', defaultMode: 'prompt', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'docker', name: 'Docker', description: 'VM des applications conteneurisées (Nextcloud, Sync-in, Immich, Home Assistant, Jellyfin…).', kind: 'vm', guestId: 103, configKey: 'ENABLE_DOCKER', defaultMode: 'prompt', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'files', name: 'Files', description: 'VM de stockage partagé, Samba et Webmin.', kind: 'vm', guestId: 104, configKey: 'ENABLE_FILES', defaultMode: 'prompt', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'xmrig', name: 'XMRig', description: 'CT de minage Monero avec optimisation CPU côté hôte.', kind: 'ct', guestId: 105, configKey: 'ENABLE_XMRIG', defaultMode: 'prompt', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'wireguard', name: 'WireGuard', description: 'CT VPN WireGuard avec profils réseau et option Tor.', kind: 'ct', guestId: 106, configKey: 'ENABLE_WIREGUARD', defaultMode: 'prompt', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'node', name: 'Node', description: 'CT Node.js et MongoDB pour applications web.', kind: 'ct', guestId: 107, configKey: 'ENABLE_NODE', defaultMode: 'skip', configurable: true, risk: 'moderate', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'mail', name: 'Mail', description: 'CT serveur de messagerie autonome.', kind: 'ct', guestId: 108, configKey: 'ENABLE_MAIL', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'dns', name: 'DNS', description: 'CT AdGuard Home et résolution DNS locale.', kind: 'ct', guestId: 109, configKey: 'ENABLE_DNS', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'monitor', name: 'Monitor', description: 'CT Uptime Kuma, ntfy et Homepage (selon options).', kind: 'ct', guestId: 110, configKey: 'ENABLE_MONITOR', defaultMode: 'skip', configurable: true, risk: 'moderate', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'ai', name: 'AI', description: 'CT Ollama, Open WebUI et OCR ; nécessite une prévalidation RAM/GPU.', kind: 'ct', guestId: 111, configKey: 'ENABLE_AI', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'auth', name: 'Authelia', description: 'CT SSO et authentification centralisée devant SWAG.', kind: 'ct', guestId: 112, configKey: 'ENABLE_AUTH', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'maps', name: 'Maps', description: 'VM Headway / OpenStreetMap ; construction longue et ressources importantes.', kind: 'vm', guestId: 113, configKey: 'ENABLE_MAPS', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'proxui', name: 'ProxUI', description: 'CT interface centrale de gestion du homelab.', kind: 'ct', guestId: 114, configKey: 'ENABLE_PROXUI', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'reconfigure'], execution: 'catalog-only' },
  { id: 'crowdsec', name: 'CrowdSec', description: 'Protection anti-bruteforce et détection de scans intégrée à SWAG.', kind: 'embedded', guestId: 101, configKey: 'ENABLE_CROWDSEC', defaultMode: false, configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'portal', name: 'Portail', description: 'Page d’accueil des services, hébergée avec SWAG ; activée par défaut.', kind: 'embedded', guestId: 101, configKey: 'ENABLE_PORTAL', defaultMode: true, configurable: true, risk: 'moderate', operations: ['status', 'reconfigure'], execution: 'catalog-only' },
  { id: 'arr', name: 'ARR', description: 'Sonarr, Radarr, Prowlarr et qBittorrent dans la VM Docker.', kind: 'embedded', guestId: 103, configKey: 'ENABLE_ARR', defaultMode: false, configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
  { id: 'webapps', name: 'Applications web', description: 'CT dynamiques Node.js/MongoDB, identifiants attribués à la demande.', kind: 'dynamic', configSource: 'runtime-registry', defaultMode: 'skip', configurable: true, risk: 'high', operations: ['status', 'install', 'reconfigure', 'remove'], execution: 'catalog-only' },
]


// Curated descriptive metadata for catalogue discovery and human review.
// These labels are not installer parameters and never grant execution capability.
const hisServiceDetails: Record<string, Pick<HisService, 'category' | 'tags' | 'prerequisites' | 'resourceDemand' | 'networkExposure' | 'dataAccess' | 'reviewNotes'>> = {
  swag: { category: 'network', tags: ['reverse-proxy', 'https', 'tls'], prerequisites: ['docker'], resourceDemand: 'moderate', networkExposure: 'public', dataAccess: ['Domaines et noms d’hôtes', 'Certificats TLS', 'Métadonnées des connexions entrantes'], reviewNotes: ['Point d’entrée exposé : vérifier les domaines, ports et règles de pare-feu.', 'Les certificats et clés privées doivent rester protégés.'] },
  docker: { category: 'platform', tags: ['containers', 'applications', 'runtime'], prerequisites: [], resourceDemand: 'variable', networkExposure: 'variable', dataAccess: ['Volumes et données des applications hébergées', 'Secrets et variables des stacks selon configuration'], reviewNotes: ['La consommation dépend des applications et images déployées.', 'Évaluer les volumes persistants avant toute opération de maintenance.'] },
  files: { category: 'storage', tags: ['samba', 'files', 'webmin'], prerequisites: [], resourceDemand: 'moderate', networkExposure: 'internal', dataAccess: ['Fichiers partagés', 'Comptes et permissions de partage'], reviewNotes: ['Les données partagées nécessitent une sauvegarde cohérente indépendante de la VM.'] },
  xmrig: { category: 'compute', tags: ['monero', 'cpu', 'mining'], prerequisites: [], resourceDemand: 'high', networkExposure: 'variable', dataAccess: ['Ressources CPU de l’invité'], reviewNotes: ['Charge CPU élevée et impact potentiel sur les autres invités.', 'Vérifier explicitement l’usage autorisé des ressources.'] },
  wireguard: { category: 'network', tags: ['vpn', 'tunnel', 'remote-access'], prerequisites: [], resourceDemand: 'low', networkExposure: 'vpn', dataAccess: ['Configuration VPN', 'Clés et profils de pairs'], reviewNotes: ['Les clés privées VPN sont des secrets et ne doivent jamais apparaître dans les journaux.'] },
  node: { category: 'platform', tags: ['nodejs', 'mongodb', 'runtime'], prerequisites: [], resourceDemand: 'moderate', networkExposure: 'internal', dataAccess: ['Bases MongoDB des applications', 'Fichiers et configurations applicatives'], reviewNotes: ['Les bases et fichiers applicatifs doivent être inclus dans une politique de sauvegarde.'] },
  mail: { category: 'communication', tags: ['email', 'smtp', 'mail-server'], prerequisites: [], resourceDemand: 'high', networkExposure: 'public', dataAccess: ['Messages et boîtes aux lettres', 'Domaines, comptes et configuration mail', 'Secrets et certificats'], reviewNotes: ['Exposition Internet et délivrabilité nécessitent une configuration DNS et réseau dédiée.'] },
  dns: { category: 'network', tags: ['dns', 'adguard', 'resolver'], prerequisites: [], resourceDemand: 'low', networkExposure: 'internal', dataAccess: ['Requêtes DNS et listes de filtrage', 'Configuration des résolveurs'], reviewNotes: ['Un changement DNS peut affecter tous les clients configurés pour utiliser ce résolveur.'] },
  monitor: { category: 'monitoring', tags: ['uptime', 'notifications', 'dashboard'], prerequisites: [], resourceDemand: 'moderate', networkExposure: 'internal', dataAccess: ['Historique de disponibilité', 'Événements et notifications selon options'], reviewNotes: ['Les notifications peuvent contenir des noms de services et des détails opérationnels.'] },
  ai: { category: 'compute', tags: ['ollama', 'webui', 'ocr', 'gpu'], prerequisites: [], resourceDemand: 'high', networkExposure: 'internal', dataAccess: ['Modèles téléchargés', 'Documents soumis aux fonctions OCR', 'Conversations selon configuration'], reviewNotes: ['Prévoir RAM, stockage et éventuellement GPU ; la disponibilité GPU doit être vérifiée.', 'Définir les règles de conservation des documents et conversations.'] },
  auth: { category: 'security', tags: ['sso', 'mfa', 'identity'], prerequisites: ['swag'], resourceDemand: 'low', networkExposure: 'public', dataAccess: ['Identités et sessions', 'Politiques d’accès et secrets d’authentification'], reviewNotes: ['Une mauvaise configuration peut bloquer l’accès aux applications protégées.'] },
  maps: { category: 'productivity', tags: ['maps', 'openstreetmap', 'geodata'], prerequisites: [], resourceDemand: 'high', networkExposure: 'variable', dataAccess: ['Données cartographiques', 'Cache et index géographiques'], reviewNotes: ['Construction et stockage volumineux ; vérifier les ressources et l’espace disque disponibles.'] },
  proxui: { category: 'platform', tags: ['management', 'dashboard', 'proxmox'], prerequisites: ['swag'], resourceDemand: 'moderate', networkExposure: 'internal', dataAccess: ['Inventaire et métriques Proxmox', 'Métadonnées de configuration et d’audit', 'Identifiants Proxmox chiffrés'], reviewNotes: ['L’accès à ProxUI donne une visibilité étendue sur l’infrastructure : protéger les comptes administrateurs.'] },
  crowdsec: { category: 'security', tags: ['security', 'threat-detection', 'bouncer'], prerequisites: ['swag'], resourceDemand: 'moderate', networkExposure: 'embedded', dataAccess: ['Journaux de sécurité SWAG', 'Décisions et adresses IP observées'], reviewNotes: ['Composant intégré à SWAG ; vérifier les décisions de blocage avant ajustement des politiques.'] },
  portal: { category: 'productivity', tags: ['homepage', 'dashboard', 'links'], prerequisites: ['swag'], resourceDemand: 'low', networkExposure: 'public', dataAccess: ['Liens et noms des services publiés'], reviewNotes: ['Éviter d’y publier des liens internes ou sensibles sans contrôle d’accès.'] },
  arr: { category: 'media', tags: ['sonarr', 'radarr', 'prowlarr', 'qbittorrent'], prerequisites: ['docker'], resourceDemand: 'moderate', networkExposure: 'variable', dataAccess: ['Bibliothèques et métadonnées multimédias', 'Téléchargements et configuration des applications'], reviewNotes: ['Les volumes montés et les droits d’accès déterminent les données réellement accessibles.'] },
  webapps: { category: 'platform', tags: ['web-apps', 'dynamic-guests', 'nodejs'], prerequisites: ['node'], resourceDemand: 'variable', networkExposure: 'variable', dataAccess: ['Données et bases propres à chaque application', 'Secrets et fichiers définis par application'], reviewNotes: ['Identifiants invités dynamiques : une instance exacte doit être sélectionnée avant toute planification.'] },
}

const hisServiceBackupDetails: Record<string, Pick<HisService, 'backupTarget' | 'backupScope' | 'restoreNotes'>> = {
  swag: { backupTarget: 'guest', backupScope: ['Configuration SWAG et virtual hosts', 'Certificats TLS et données ACME'], restoreNotes: ['Vérifier DNS, ports entrants et dépendances Docker après restauration.', 'Protéger les certificats et clés privées.'] },
  docker: { backupTarget: 'guest', backupScope: ['Volumes persistants des applications', 'Fichiers Compose et configuration des stacks', 'Exports cohérents des bases applicatives'], restoreNotes: ['Une image VM ne garantit pas la cohérence des bases en cours d’écriture.', 'Restaurer bases et volumes dans l’ordre propre à chaque application.'] },
  files: { backupTarget: 'guest', backupScope: ['Fichiers partagés', 'ACL, propriétaires et configuration Samba'], restoreNotes: ['Vérifier propriétaires, ACL et montages après restauration.', 'Tester un échantillon de fichiers et les droits d’accès.'] },
  xmrig: { backupTarget: 'guest', backupScope: ['Configuration du service et paramètres de lancement'], restoreNotes: ['Réexaminer l’autorisation d’usage CPU et les limites de ressources avant redémarrage.'] },
  wireguard: { backupTarget: 'guest', backupScope: ['Configuration WireGuard', 'Clés et profils de pairs'], restoreNotes: ['Protéger les clés privées ; vérifier routes, adresses et pairs avant réactivation.'] },
  node: { backupTarget: 'guest', backupScope: ['Bases MongoDB des applications', 'Fichiers, configurations et secrets applicatifs'], restoreNotes: ['Créer des dumps cohérents des bases en complément de l’image invité.', 'Restaurer les bases avant de relancer les applications dépendantes.'] },
  mail: { backupTarget: 'guest', backupScope: ['Boîtes aux lettres', 'Configuration SMTP/IMAP et domaines', 'Certificats, clés et comptes'], restoreNotes: ['Vérifier DNS, certificats, files et identités après restauration.'] },
  dns: { backupTarget: 'guest', backupScope: ['Configuration AdGuard Home', 'Listes, règles, réécritures et paramètres DNS'], restoreNotes: ['Valider upstreams et clients avant de remettre le résolveur en service.'] },
  monitor: { backupTarget: 'guest', backupScope: ['Base Uptime Kuma et historique', 'Configuration ntfy et données persistantes', 'Configuration Homepage'], restoreNotes: ['Vérifier URLs de callback, secrets de notification et endpoints surveillés.'] },
  ai: { backupTarget: 'guest', backupScope: ['Modèles à conserver', 'Configuration Ollama/Open WebUI', 'Documents OCR et conversations si leur conservation est souhaitée'], restoreNotes: ['Les modèles volumineux peuvent être retéléchargés ; définir les données personnelles à conserver.'] },
  auth: { backupTarget: 'guest', backupScope: ['Configuration Authelia', 'Stockage utilisateurs, secrets et clés', 'Données de second facteur selon configuration'], restoreNotes: ['Conserver les secrets de chiffrement hors de l’invité ; tester un compte de secours avant bascule.'] },
  maps: { backupTarget: 'guest', backupScope: ['Données cartographiques et index', 'Configuration et base applicative', 'Caches à conserver selon durée'], restoreNotes: ['Prévoir le volume et le temps de reconstruction des index cartographiques.'] },
  proxui: { backupTarget: 'guest', backupScope: ['Base MongoDB et configuration persistante', 'Clé PROXOS_ENCRYPTION_KEY', 'Configuration TLS et secrets externes nécessaires'], restoreNotes: ['Sauvegarder la clé de chiffrement séparément : sans elle, les tokens enregistrés ne sont pas déchiffrables.', 'Vérifier les connexions Proxmox après reprise.'] },
  crowdsec: { backupTarget: 'parent-guest', backupScope: ['Configuration CrowdSec et collections', 'Décisions locales utiles', 'Configuration du bouncer SWAG'], restoreNotes: ['Restaurer avec le CT SWAG parent ; vérifier décisions et bouncer après reprise.'] },
  portal: { backupTarget: 'parent-guest', backupScope: ['Configuration et liens du portail', 'Assets personnalisés éventuels'], restoreNotes: ['Restaurer avec le CT SWAG parent ; vérifier liens et protection d’accès.'] },
  arr: { backupTarget: 'parent-guest', backupScope: ['Configuration et bases Sonarr/Radarr/Prowlarr/qBittorrent', 'Files de téléchargement', 'Métadonnées des bibliothèques et chemins de montage'], restoreNotes: ['Restaurer avec la VM Docker parent ; vérifier montages et permissions.', 'Les médias peuvent être sur un volume distinct et nécessiter une sauvegarde séparée.'] },
  webapps: { backupTarget: 'dynamic-guest', backupScope: ['Base et fichiers de chaque application', 'Secrets et configuration propres à chaque instance', 'Identité exacte de l’invité dynamique'], restoreNotes: ['Inventorier chaque instance depuis le registre runtime ; ne jamais déduire son ID.', 'Restaurer les données et secrets avec l’invité exact correspondant.'] },
}

const hisServiceAccessDetails: Record<string, Pick<HisService, 'accessConfigKeys' | 'accessNotes'>> = {
  swag: { accessConfigKeys: ['DOMAIN', 'LE_EMAIL'], accessNotes: ['Passerelle HTTPS commune ; les domaines des applications sont déclarés dans leurs propres variables.', 'Les valeurs configurées ne sont pas lues ici : aucun nom d’hôte effectif n’est déduit.'] },
  docker: { accessConfigKeys: ['NEXTCLOUD_SUBDOMAIN', 'SYNCIN_SUBDOMAIN', 'IMMICH_SUBDOMAIN', 'JELLYFIN_SUBDOMAIN', 'HOMEASSISTANT_SUBDOMAIN', 'COLLABORA_SUBDOMAIN', 'ONLYOFFICE_SUBDOMAIN'], accessNotes: ['Les sous-domaines peuvent être vides ou multiples ; la valeur réelle et l’exposition effective doivent être vérifiées sur l’hôte.'] },
  files: { accessConfigKeys: [], accessNotes: ['Aucune variable de sous-domaine dédiée n’est déclarée dans le schéma HIS.'] },
  xmrig: { accessConfigKeys: [], accessNotes: ['Aucune route HTTP ni variable de sous-domaine dédiée n’est déclarée dans le schéma HIS.'] },
  wireguard: { accessConfigKeys: [], accessNotes: ['Accès VPN par configuration de pairs ; aucun sous-domaine dédié n’est déclaré dans le schéma HIS.'] },
  node: { accessConfigKeys: ['NODE_SUBDOMAIN'], accessNotes: ['La valeur vide signifie que le proxy SWAG n’est pas configuré pour ce service.'] },
  mail: { accessConfigKeys: ['MAIL_SUBDOMAIN'], accessNotes: ['Le nom configuré participe au nom du serveur mail ; vérifier aussi MX, DNS inverse et certificats.'] },
  dns: { accessConfigKeys: [], accessNotes: ['Service DNS interne ; aucun sous-domaine de publication web dédié n’est déclaré.'] },
  monitor: { accessConfigKeys: ['NTFY_SUBDOMAIN', 'HOMEPAGE_SUBDOMAIN', 'KUMA_SUBDOMAIN'], accessNotes: ['Certaines valeurs vides signifient LAN/VPN uniquement ; Homepage est signalé comme déconseillé en exposition publique.'] },
  ai: { accessConfigKeys: ['AI_SUBDOMAIN'], accessNotes: ['Valeur vide = pas de publication Internet selon le schéma HIS ; Open WebUI doit avoir les inscriptions ouvertes désactivées avant exposition.'] },
  auth: { accessConfigKeys: ['AUTH_SUBDOMAIN'], accessNotes: ['Portail d’authentification ; vérifier les règles d’accès et la dépendance SWAG.'] },
  maps: { accessConfigKeys: ['MAPS_SUBDOMAIN'], accessNotes: ['Publication via SWAG ; vérifier DNS et certificat avant ouverture.'] },
  proxui: { accessConfigKeys: ['PROXUI_SUBDOMAIN'], accessNotes: ['Interface d’administration sensible ; limiter l’exposition et exiger une authentification forte.'] },
  crowdsec: { accessConfigKeys: [], accessNotes: ['Composant de sécurité intégré à SWAG ; pas de sous-domaine autonome déclaré.'] },
  portal: { accessConfigKeys: ['PORTAL_SUBDOMAIN'], accessNotes: ['Le portail peut publier les liens des services ; ne pas exposer de liens internes sans contrôle d’accès.'] },
  arr: { accessConfigKeys: [], accessNotes: ['Aucune variable de sous-domaine dédiée à ARR n’est déclarée dans le schéma HIS.'] },
  webapps: { accessConfigKeys: ['NODE_SUBDOMAIN'], accessNotes: ['Les webapps partagent le point d’entrée Node ; les noms d’hôtes individuels ne sont pas exposés par le registre runtime actuel.'] },
}

export const hisServices: HisService[] = baseHisServices.map((service) => {
  const details = hisServiceDetails[service.id]
  const backup = hisServiceBackupDetails[service.id]
  const access = hisServiceAccessDetails[service.id]
  if (!details || !backup || !access) throw new Error('Missing HIS catalogue metadata: ' + service.id)
  return { ...service, ...details, ...backup, ...access }
})
