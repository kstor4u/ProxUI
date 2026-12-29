<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from '../i18n'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import VChart from 'vue-echarts'
import { use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { GraphChart } from 'echarts/charts'
import { LegendComponent, TooltipComponent } from 'echarts/components'
import { api, apiError } from '../services/api'
import { buildHisOperatorChangePreviews, buildHisOperatorFindings, buildHisOperatorProposals, isHisOperatorFindingReviewed } from '../services/hisDiagnostics'
import { buildHisOperatorChangePlanRunbook } from '../services/hisChangePlanRunbook'
import { buildHisStatusTransitions } from '../services/hisStatusHistory'
import { buildHisBackupRestorePreview, isHisBackupRestorePreviewCurrent, isHisBackupRestorePreviewFresh, type HisBackupRestorePreview } from '../services/hisBackupRestorePreview'
import { buildHisBackupRestoreRunbook } from '../services/hisBackupRestoreRunbook'
import { buildHisRouteGuestMapping } from '../services/hisRouteGuestMapping'
import { buildHisRouteCertificateMapping } from '../services/hisRouteCertificateMapping'
import { buildHisRouteConsistencyFindings } from '../services/hisRouteConsistency'
import { buildHisRouteDiagnosticJson, buildHisRouteDiagnosticMarkdown, buildHisRouteDiagnosticReport } from '../services/hisRouteDiagnosticReport'
import { useAuthStore } from '../stores/auth'
import HisVersionSourcesPanel from '../components/HisVersionSourcesPanel.vue'
import HisCatalogComparisonPanel from '../components/HisCatalogComparisonPanel.vue'
import HisTopologyPanel from '../components/HisTopologyPanel.vue'

const { t, locale } = useI18n()
type HisMode = 'prompt' | 'keep' | 'run' | 'cleanup' | 'remove' | 'skip'
type HisService = {
  id: string
  name: string
  description: string
  kind: 'ct' | 'vm' | 'host' | 'embedded' | 'dynamic'
  guestId?: number
  configKey?: string
  configSource?: 'answers-schema' | 'runtime-registry'
  defaultMode: HisMode | boolean
  configurable: boolean
  risk: 'low' | 'moderate' | 'high' | 'destructive'
  operations: Array<'status' | 'install' | 'reconfigure' | 'update' | 'remove'>
  execution: 'catalog-only'
  category: 'network' | 'platform' | 'storage' | 'security' | 'monitoring' | 'compute' | 'communication' | 'media' | 'productivity'
  tags: string[]
  prerequisites: string[]
  resourceDemand: 'low' | 'moderate' | 'high' | 'variable'
  networkExposure: 'internal' | 'vpn' | 'public' | 'embedded' | 'variable'
  dataAccess: string[]
  reviewNotes: string[]
  backupTarget: 'guest' | 'parent-guest' | 'dynamic-guest'
  backupScope: string[]
  restoreNotes: string[]
  accessConfigKeys: string[]
  accessNotes: string[]
}
const auth = useAuthStore()
const services = ref<HisService[]>([])
const catalogSearch = ref('')
const catalogCategory = ref('all')
const catalogHealth = ref('all')
const backupTargetLabels: Record<HisService['backupTarget'], string> = { guest: 'Sauvegarde de l’invité Proxmox', 'parent-guest': 'Sauvegarde de l’invité parent', 'dynamic-guest': 'Sauvegarde de l’invité runtime exact' }
const categoryLabels: Record<HisService['category'], string> = { network: 'Réseau', platform: 'Plateforme', storage: 'Stockage', security: 'Sécurité', monitoring: 'Supervision', compute: 'Calcul', communication: 'Communication', media: 'Média', productivity: 'Productivité' }
const filteredServices = computed(() => {
  const query = catalogSearch.value.trim().toLocaleLowerCase()
  return services.value.filter((service) => {
    const categoryMatches = catalogCategory.value === 'all' || service.category === catalogCategory.value
    const searchable = [service.name, service.id, service.description, ...service.tags].join(' ').toLocaleLowerCase()
    const healthMatches = catalogHealth.value === 'all' || serviceHealth(service.id) === catalogHealth.value
    return categoryMatches && healthMatches && (!query || searchable.includes(query))
  })
})
const executionReady = ref(false)
const executionMessage = ref('')
const statusReady = ref(false)
const statusMessage = ref('')
const statusServices = ref<string[]>([])
type HisStatusState = 'running' | 'stopped' | 'degraded' | 'not_found' | 'unknown' | 'failed'
type HisStatusObservation = {
  jobId: string
  serviceId: string
  guestId: number
  state: HisStatusState
  components: Array<{ name: string; state: HisStatusState }>
  observedAt: string
  routeInventoryStatus?: 'complete' | 'partial' | 'unavailable'
  routeCount?: number
  uncoveredRouteCount?: number
  unknownRouteCount?: number
  unresolvedDnsRouteCount?: number
  unknownDnsRouteCount?: number
  certificateCount?: number
  expiredCertificateCount?: number
}
type HisOperatorReview = {
  findingId: string
  severity: 'critical' | 'warning' | 'info'
  serviceId: string
  message: string
  detail?: string
  recommendation: string
  reviewedAt: string
}
type HisOperatorChangeReview = {
  previewId: string
  findingId: string
  serviceId: string
  kind: 'dns-record-review' | 'tls-san-review' | 'route-owner-review'
  decision: 'needs_evidence' | 'accepted_for_planning' | 'rejected'
  evidence: string
  sourceJobId: string
  routeSnapshotDigest: string
  reviewedAt: string
}
type HisOperatorChangePlanDraft = {
  _id: string
  previewId: string
  findingId: string
  serviceId: string
  kind: 'dns-record-review' | 'tls-san-review' | 'route-owner-review'
  idempotencyKey: string
  planDigest: string
  sourceJobId?: string
  routeSnapshotDigest?: string
  sourceObservedAt?: string
  sourceReviewedAt?: string
  proposal: Record<string, string | number | string[]>
  preconditions: string[]
  impacts: string[]
  rollback: string
  status: 'draft' | 'approved-for-manual-review' | 'rejected' | 'withdrawn' | 'stale'
  staleReason?: 'observation-missing' | 'observation-stale' | 'observation-superseded' | 'review-missing' | 'snapshot-changed'
  staleAt?: string
  executionAvailable: false
  expiresAt: string
  createdAt: string
  reviewedAt?: string
}
type HisOperatorChangePlanForm = {
  recordName: string
  recordType: 'A' | 'AAAA' | 'CNAME' | ''
  targetValue: string
  ttlSeconds: string
  hostname: string
  expectedSans: string
  certificateSource: 'existing-acme' | 'new-acme' | ''
  challengeMethod: 'http-01' | 'dns-01' | ''
  routeFile: string
  serviceId: string
  upstreamHost: string
  upstreamPort: string
}
type HisStatusJob = {
  jobId: string
  requestId: string
  serviceId: string
  operation: 'status'
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  createdAt: string
  updatedAt: string
  result?: { schemaVersion: 1; requestId: string; result: { schemaVersion: 1; serviceId: string; operation: 'status'; guestId: number; state: HisStatusState; components: Array<{ name: string; state: HisStatusState }>; observedAt: string; routeInventory?: { status: 'complete' | 'partial' | 'unavailable'; domains: string[]; routes?: Array<{ domain: string; serviceId: 'docker' | 'monitor' | 'ai' | 'proxui' | 'portal' | 'webapps' | null; certificateCoverage: 'covered' | 'not_covered' | 'unknown'; dnsStatus: 'resolved' | 'unresolved' | 'unknown' }>; certificates: Array<{ name: string; expiresAt: string | null; state: 'valid' | 'expiring_soon' | 'expired' | 'unknown'; domains?: string[] }>; unreferencedCertificatesStatus?: 'complete' | 'partial' | 'unavailable'; unreferencedCertificates?: Array<{ name: string; expiresAt: string | null; state: 'valid' | 'expiring_soon' | 'expired' | 'unknown'; domains?: string[] }>; error?: string } } }
  error?: string
}
type HisInventoryMatch = {
  serverId: string
  serverName: string
  node: string
  type: 'ct' | 'vm'
  vmid: number
  name?: string
  status: string
}
type HisInventoryService = {
  serviceId: string
  state: 'present' | 'multiple' | 'absent' | 'unknown' | 'host-present' | 'host-absent' | 'untracked'
  guestId?: number
  guestType?: 'ct' | 'vm'
  matches: HisInventoryMatch[]
  explanation: string
}
type HisBackupArchive = { volid: string; storage: string; format?: string; size?: number; ctime?: number; vmid?: number; notes?: string }
type HisBackupTargetResult = { key: string; label: string; serverId: string; node: string; type: 'qemu' | 'lxc'; vmid: number; backups: HisBackupArchive[]; error?: string }
type HisBackupPolicy = { serviceId: string; enabled: boolean; maxAgeDays: number; minimumArchives: number; updatedAt?: string }
type HisInventory = {
  coverage: 'complete' | 'partial' | 'unavailable'
  servers: Array<{ id: string; name: string; status: 'online' | 'partial' | 'offline'; guestCount: number; error?: string }>
  services: HisInventoryService[]
  fetchedAt: string
}
type HisRuntimeState = {
  guest: { state: 'running' | 'stopped' | 'unknown'; freshness: 'fresh' | 'stale' | 'unknown' }
  service: { state: 'healthy' | 'degraded' | 'stopped' | 'unknown' | 'not-installed'; freshness: 'fresh' | 'stale' | 'unknown' }
  version: { value?: string; source?: 'his-installer' | 'package-manager' | 'container-image' | 'service-probe' | 'operator-declared'; freshness: 'fresh' | 'stale' | 'unknown' }
}
type HisRuntimeEntry = {
  serviceId: string
  instanceId: string
  relation: 'standalone' | 'embedded'
  parentInstanceId?: string
  guest: { serverId: string; type: 'ct' | 'vm'; id: number; node?: string }
  source: 'his-installer' | 'his-agent' | 'operator-declared'
  discoveredAt: string
  lastSeenAt: string
  state: HisRuntimeState
}
type HisRuntimeCoverage = { status: 'complete' | 'partial' | 'unavailable'; servers: Array<{ serverId: string; serverName: string; status: 'online' | 'partial' | 'offline'; expectedNodes?: number; queriedNodes?: number; observedAt?: string; reason?: string }> }
type HisEmbeddedDiscovery = { serviceId: string; name: string; parentServiceId?: string; serverId: string; serverName: string; guestId: number; guestType?: 'ct' | 'vm'; parentInstanceId?: string; componentInstanceId?: string; state: 'observed' | 'host-present-unverified' | 'host-absent' | 'unknown' | 'ambiguous' | 'orphaned'; explanation: string }
type HisRuntimeResponse = { generatedAt: string; coverage: HisRuntimeCoverage; embeddedComponents: HisEmbeddedDiscovery[]; entries: HisRuntimeEntry[]; duplicateInstanceIds: string[] }
const runtime = ref<HisRuntimeResponse | null>(null)
type CatalogHealth = 'healthy' | 'degraded' | 'stopped' | 'not-installed' | 'stale' | 'unknown'
function serviceRuntimeEntries(serviceId: string) {
  return runtime.value?.entries.filter((entry) => entry.serviceId === serviceId) ?? []
}
function serviceHealth(serviceId: string): CatalogHealth {
  const entries = serviceRuntimeEntries(serviceId)
  if (!entries.length) return 'unknown'
  const states = entries.map((entry) => {
    if (entry.state.service.freshness === 'stale') return 'stale'
    if (entry.state.service.freshness !== 'fresh') return 'unknown'
    return entry.state.service.state
  })
  if (states.every((state) => state === states[0])) return states[0] as CatalogHealth
  return 'unknown'
}
const catalogHealthLabels: Record<CatalogHealth, string> = {
  healthy: 'Sain', degraded: 'Dégradé', stopped: 'Arrêté', 'not-installed': 'Non installé', stale: 'Donnée périmée', unknown: 'Inconnu',
}
const runtimeLoading = ref(false)
const runtimeError = ref('')
const runtimeStateLabels = { running: 'En fonctionnement', stopped: 'Arrêté', unknown: 'Inconnu', healthy: 'Sain', degraded: 'Dégradé', 'not-installed': 'Non installé' } as const
const freshnessLabels = { fresh: 'À jour', stale: 'Périmé', unknown: 'Non vérifié' } as const
const inventory = ref<HisInventory | null>(null)
const backupCoverageLoading = ref<Record<string, boolean>>({})
const backupCoverageResults = ref<Record<string, HisBackupTargetResult[]>>({})
const backupCoverageObservedAt = ref<Record<string, string>>({})
const backupCoverageErrors = ref<Record<string, string>>({})
const backupRestorePreviews = ref<Record<string, HisBackupRestorePreview>>({})
const backupRestoreRunbookCopied = ref<Record<string, boolean>>({})
const backupRestoreRunbookErrors = ref<Record<string, string>>({})
const backupPolicies = ref<Record<string, HisBackupPolicy>>({})
const backupPolicySaving = ref<Record<string, boolean>>({})
const backupPolicyErrors = ref<Record<string, string>>({})
const backupPolicyLoadError = ref('')
const inventoryLoading = ref(false)
const inventoryError = ref('')
const inventoryStateLabels: Record<HisInventoryService['state'], string> = {
  present: 'Invité Proxmox présent',
  multiple: 'Plusieurs invités trouvés',
  absent: 'Invité Proxmox absent',
  unknown: 'Présence inconnue',
  'host-present': 'Machine hôte présente',
  'host-absent': 'Machine hôte absente',
  untracked: 'Non suivi automatiquement',
}
const inventoryCoverageLabels: Record<HisInventory['coverage'], string> = {
  complete: 'Inventaire Proxmox complet',
  partial: 'Inventaire Proxmox partiel',
  unavailable: 'Aucun inventaire Proxmox disponible',
}
const statusJobs = ref<Record<string, HisStatusJob>>({})
const statusLoading = ref<Record<string, boolean>>({})
const statusErrors = ref<Record<string, string>>({})
const statusHistory = ref<HisStatusObservation[]>([])
const routeDiagnosticCopied = ref<Record<string, boolean>>({})
const routeDiagnosticErrors = ref<Record<string, string>>({})
const statusTransitions = computed(() => buildHisStatusTransitions(statusHistory.value))
const statusHistoryError = ref('')
const operatorReviews = ref<Record<string, HisOperatorReview>>({})
const operatorReviewSaving = ref<Record<string, boolean>>({})
const operatorReviewErrors = ref<Record<string, string>>({})
const operatorChangeReviews = ref<Record<string, HisOperatorChangeReview>>({})
const operatorChangeReviewSaving = ref<Record<string, boolean>>({})
const operatorChangeReviewErrors = ref<Record<string, string>>({})
const operatorChangePlanDrafts = ref<HisOperatorChangePlanDraft[]>([])
const operatorChangePlanForms = ref<Record<string, HisOperatorChangePlanForm>>({})
const operatorChangePlanSaving = ref<Record<string, boolean>>({})
const operatorChangePlanErrors = ref<Record<string, string>>({})
const operatorChangePlanDecisionSaving = ref<Record<string, boolean>>({})
const operatorChangePlanDecisionErrors = ref<Record<string, string>>({})
const operatorChangePlanRunbookCopied = ref<Record<string, boolean>>({})
const operatorChangePlanRunbookErrors = ref<Record<string, string>>({})
const operatorChangePlanDraftByPreview = computed(() => Object.fromEntries([...operatorChangePlanDrafts.value].reverse().map((draft) => [draft.previewId, draft])))
const operatorChangeStaleReasonLabels: Record<NonNullable<HisOperatorChangePlanDraft['staleReason']>, string> = {
  'observation-missing': 'Observation SWAG absente',
  'observation-stale': 'Observation SWAG périmée ou horodatage invalide',
  'observation-superseded': 'Une nouvelle sonde est arrivée après la revue',
  'review-missing': 'Empreinte de revue manquante',
  'snapshot-changed': 'Le contenu DNS/TLS/routes a changé',
}
const operatorChangeStaleReasonLabel = (reason?: HisOperatorChangePlanDraft['staleReason']) => reason ? operatorChangeStaleReasonLabels[reason] : 'Cause non enregistrée'
const operatorFindings = computed(() => buildHisOperatorFindings(statusJobs.value, backupCoverageResults.value, backupCoverageErrors.value, Date.now(), statusHistory.value, backupPolicies.value))
const operatorProposals = computed(() => buildHisOperatorProposals(operatorFindings.value))
const operatorChangePreviews = computed(() => buildHisOperatorChangePreviews(operatorFindings.value, statusJobs.value.swag?.jobId ?? ''))
const hasOperatorObservations = computed(() => Object.values(statusJobs.value).some((job) => job.status === 'succeeded' || job.status === 'failed') || Object.values(backupCoverageResults.value).some((targets) => targets.length > 0) || Object.values(backupCoverageErrors.value).some(Boolean))
const operatorSeverityCounts = computed(() => ({
  critical: operatorFindings.value.filter((finding) => finding.severity === 'critical').length,
  warning: operatorFindings.value.filter((finding) => finding.severity === 'warning').length,
  info: operatorFindings.value.filter((finding) => finding.severity === 'info').length,
}))
const statusServiceIds = new Set(['proxui', 'docker', 'docker-engine', 'docker-apps', 'swag', 'monitor', 'dns', 'mail', 'crowdsec', 'node', 'xmrig', 'ai', 'wireguard'])
const stateLabels: Record<HisStatusState, string> = {
  running: 'En fonctionnement',
  stopped: 'Arrêté',
  degraded: 'Dégradé',
  not_found: 'Non installé',
  unknown: 'Inconnu',
  failed: 'Échec',
}
const jobStateLabels: Record<HisStatusJob['status'], string> = {
  queued: 'En attente',
  running: 'En cours',
  succeeded: 'Terminé',
  failed: 'Échec',
}
const pollTimers = new Map<string, ReturnType<typeof setTimeout>>()
let viewActive = true
type HisPreprodAttestation = {
  runId: string
  instanceId: string
  target: { serverId: string; guestType: 'qemu' | 'lxc'; guestId: number; instanceId: string }
  agentVersion: string
  protocolVersion: 1
  proxmoxVersion: string
  checks: Array<{ id: string; status: 'passed' | 'failed'; evidenceDigest: string }>
  keyFingerprint: string
  bundleDigest: string
  runnerKeyId: string
  attestationDigest: string
  status: 'submitted' | 'approved' | 'rejected' | 'revoked'
  expiresAt?: string | null
  createdAt: string
}
const preprodAttestations = ref<HisPreprodAttestation[]>([])
const preprodLoading = ref(false)
const preprodError = ref('')
const preprodSaving = ref<Record<string, boolean>>({})
const preprodDecisionErrors = ref<Record<string, string>>({})
const preprodConfirmations = ref<Record<string, string>>({})
const loading = ref(true)
const error = ref('')
const kindLabels: Record<HisService['kind'], string> = {
  ct: 'Conteneur LXC',
  vm: 'Machine virtuelle',
  host: 'Hôte Proxmox',
  embedded: 'Intégré à un service',
  dynamic: 'Dynamique',
}
const modeLabels: Record<string, string> = {
  prompt: 'Choix demandé',
  keep: 'Installer si absent',
  run: 'Réappliquer la configuration',
  cleanup: 'Réinstaller à neuf',
  remove: 'Supprimer',
  skip: 'Ignorer',
  true: 'Activé par défaut',
  false: 'Désactivé par défaut',
}

use([CanvasRenderer, GraphChart, LegendComponent, TooltipComponent])

// Keep this view aligned with backend/src/services/his/dependencies.ts.
// Direction: consumer -> prerequisite, except deployment-order links.
const dependencyNodes = [
  { id: 'swag', name: 'SWAG', category: 0, symbolSize: 48 },
  { id: 'docker', name: 'Docker', category: 1, symbolSize: 52 },
  { id: 'files', name: 'Files', category: 1, symbolSize: 48 },
  { id: 'xmrig', name: 'XMRig', category: 0, symbolSize: 42 },
  { id: 'wireguard', name: 'WireGuard', category: 0, symbolSize: 48 },
  { id: 'node', name: 'Node', category: 0, symbolSize: 44 },
  { id: 'mail', name: 'Mail', category: 0, symbolSize: 44 },
  { id: 'dns', name: 'DNS', category: 0, symbolSize: 44 },
  { id: 'monitor', name: 'Monitor', category: 0, symbolSize: 46 },
  { id: 'ai', name: 'AI', category: 0, symbolSize: 42 },
  { id: 'auth', name: 'Authelia', category: 0, symbolSize: 48 },
  { id: 'maps', name: 'Maps', category: 1, symbolSize: 44 },
  { id: 'proxui', name: 'ProxUI', category: 0, symbolSize: 48 },
  { id: 'crowdsec', name: 'CrowdSec', category: 2, symbolSize: 44 },
  { id: 'portal', name: 'Portail', category: 2, symbolSize: 42 },
  { id: 'arr', name: 'ARR', category: 2, symbolSize: 42 },
  { id: 'webapps', name: 'Webapps', category: 3, symbolSize: 44 },
]
const dependencyLinks = [
  { source: 'proxui', target: 'swag', kind: 'required', kindLabel: 'Obligatoire', detail: 'ProxUI exige SWAG dans le parcours d’installation.' },
  { source: 'arr', target: 'docker', kind: 'required', kindLabel: 'Obligatoire', detail: 'ARR est déployé dans la VM Docker.' },
  { source: 'crowdsec', target: 'swag', kind: 'required', kindLabel: 'Obligatoire', detail: 'CrowdSec est intégré à l’environnement SWAG.' },
  { source: 'portal', target: 'swag', kind: 'required', kindLabel: 'Obligatoire', detail: 'Le portail est hébergé dans SWAG.' },
  { source: 'maps', target: 'auth', kind: 'conditional', kindLabel: 'Conditionnelle', detail: 'Active si Maps utilise Authelia (MAPS_AUTH=authelia, ou auto avec Authelia activé).' },
  { source: 'wireguard', target: 'dns', kind: 'conditional', kindLabel: 'Conditionnelle', detail: 'Active si DNS et DNS_FOR_WG sont activés.' },
  { source: 'mail', target: 'swag', kind: 'integration', kindLabel: 'Intégration', detail: 'Mail peut synchroniser les certificats SWAG ; SWAG n’est pas obligatoire pour tous les parcours Mail.' },
  { source: 'swag', target: 'docker', kind: 'integration', kindLabel: 'Intégration', detail: 'SWAG peut publier des applications Docker selon les options et sous-domaines.' },
  { source: 'files', target: 'docker', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'Files est exécuté avant Docker dans le script principal.' },
  { source: 'docker', target: 'swag', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'Docker est exécuté avant SWAG dans le script principal.' },
  { source: 'swag', target: 'wireguard', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'SWAG est exécuté avant WireGuard dans le script principal.' },
  { source: 'wireguard', target: 'dns', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'WireGuard est configuré avant DNS dans le script principal.' },
  { source: 'wireguard', target: 'node', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'WireGuard est exécuté avant Node dans le script principal.' },
  { source: 'node', target: 'auth', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'Node est exécuté avant Authelia dans le script principal.' },
  { source: 'auth', target: 'maps', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'Authelia est exécuté avant Maps dans le script principal.' },
  { source: 'maps', target: 'webapps', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'Maps est exécuté avant les webapps dans le script principal.' },
  { source: 'webapps', target: 'mail', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'Les webapps sont exécutées avant Mail dans le script principal.' },
  { source: 'mail', target: 'dns', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'Mail est exécuté avant DNS dans le script principal.' },
  { source: 'dns', target: 'monitor', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'DNS est exécuté avant Monitor dans le script principal.' },
  { source: 'monitor', target: 'proxui', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'Monitor est exécuté avant ProxUI dans le script principal.' },
  { source: 'proxui', target: 'ai', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'ProxUI est exécuté avant AI dans le script principal.' },
  { source: 'ai', target: 'crowdsec', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'AI est exécuté avant CrowdSec dans le script principal.' },
  { source: 'crowdsec', target: 'arr', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'CrowdSec est exécuté avant ARR dans le script principal.' },
  { source: 'arr', target: 'xmrig', kind: 'deployment-order', kindLabel: 'Ordre observé', detail: 'ARR est exécuté avant XMRig dans le script principal.' },
]
const dependencyGraphOption = computed(() => ({
  animation: false,
  tooltip: {
    trigger: 'item',
    formatter: (params: { dataType?: string; data?: { name?: string; kindLabel?: string; detail?: string; id?: string } }) => {
      if (params.dataType === 'edge') {
        return '<strong>' + (params.data?.kindLabel ?? 'Relation') + '</strong><br>' + (params.data?.detail ?? '')
      }
      return '<strong>' + (params.data?.name ?? params.data?.id ?? '') + '</strong>'
    },
  },
  legend: { data: ['VM', 'CT', 'Intégré', 'Dynamique'], bottom: 0, textStyle: { color: '#94a3b8' } },
  series: [{
    type: 'graph',
    layout: 'force',
    data: dependencyNodes,
    categories: [
      { name: 'CT', itemStyle: { color: '#3b82f6' } },
      { name: 'VM', itemStyle: { color: '#8b5cf6' } },
      { name: 'Intégré', itemStyle: { color: '#0d9488' } },
      { name: 'Dynamique', itemStyle: { color: '#d97706' } },
    ],
    links: dependencyLinks.map((edge) => ({
      ...edge,
      lineStyle: {
        color: edge.kind === 'required' ? '#16a34a' : edge.kind === 'conditional' ? '#d97706' : edge.kind === 'integration' ? '#0ea5e9' : '#64748b',
        type: edge.kind === 'conditional' ? 'dashed' : edge.kind === 'integration' ? 'dotted' : 'solid',
        width: edge.kind === 'required' ? 2.5 : 1.5,
        curveness: 0.12,
        opacity: 0.8,
      },
    })),
    edgeSymbol: ['none', 'arrow'],
    edgeSymbolSize: 8,
    roam: true,
    draggable: true,
    label: { show: true, position: 'right', color: '#e2e8f0', fontSize: 11 },
    emphasis: { focus: 'adjacency', lineStyle: { width: 3 } },
    force: { repulsion: 420, edgeLength: 125, gravity: 0.08 },
    scaleLimit: { min: 0.5, max: 3 },
  }],
}))
type HisSimulation = {
  mode: 'simulation-only'
  requested: string[]
  deploymentOrder: string[]
  automaticallyAdded: Array<{ id: string; name: string; reason: 'required-dependency' }>
  integrations: Array<{ service: string; requires: string; explanation: string }>
  embeddedServices: Array<{ id: string; name: string; guestId: number }>
  reviewRequired: Array<{ id: string; name: string; risk: string }>
  executionAvailable: false
}

type HisLifecyclePlan = {
  _id: string
  planDigest: string
  status: 'pending-approval' | 'approved' | 'rejected' | 'cancelled' | 'expired' | 'execution-blocked'
  expiresAt: string
  plan: {
    serviceId: string
    operation: 'install' | 'reconfigure' | 'update' | 'remove'
    risk: string
    status: 'reviewable' | 'blocked'
    preconditions: Array<{ code: string; state: 'passed' | 'failed' | 'unknown' | 'acknowledgement-required'; detail: string }>
    steps: Array<{ index: number; serviceId: string; operation: 'install' | 'reconfigure' | 'update' | 'remove' | 'no-op'; target: { guestType: 'ct' | 'vm'; guestId: number }; reason: string }>
    integrations: Array<{ service: string; requires: string }>
    impacts: string[]
    requiresSecondConfirmation: boolean
    executionAvailable: false
  }
}
type HisV2PreflightOperation = {
  operationId: string
  planId: string
  planDigest: string
  status: 'accepted' | 'queued' | 'running' | 'cancel_requested' | 'succeeded' | 'failed' | 'cancelled' | 'preflight_passed' | 'reconciliation_required' | 'expired'
  receipt?: { effectState: 'not_started' | 'verified' | 'partial' | 'unknown'; receiptCode: string; observedAt: string }
  error?: string
}
type HisReconciliationRecord = {
  _id: string
  planDigest: string
  decision: 'confirm-no-effect' | 'confirm-completed' | 'keep-ambiguous'
  actorId: string
  decidedAt: string
  auditDetail: string
  receipt: { effectState: 'not_started' | 'verified_complete' | 'ambiguous'; observedAt: string; checks: Array<{ code: string; passed: boolean; detail: string }> }
}
const lifecycleOperation = ref<'install' | 'reconfigure' | 'remove'>('install')
const lifecycleServiceId = ref('swag')
const lifecycleServerId = ref('')
const lifecycleRuntimeIdentity = ref('')
const lifecyclePlan = ref<HisLifecyclePlan | null>(null)
const lifecycleLoading = ref(false)
const lifecycleError = ref('')
const lifecycleAcknowledged = ref(false)
const lifecycleBackupReviewed = ref(false)
const lifecycleSecondConfirmation = ref('')
const reconciliationRecords = ref<HisReconciliationRecord[]>([])
const reconciliationLoading = ref(false)
const reconciliationError = ref('')
const reconciliationReceiptText = ref('')
const reconciliationDecision = ref<HisReconciliationRecord['decision']>('keep-ambiguous')
const reconciliationSubmitting = ref(false)
const lifecyclePreflight = ref<HisV2PreflightOperation | null>(null)
const preflightLoading = ref(false)
const preflightError = ref('')
let preflightTimer: ReturnType<typeof setTimeout> | undefined
const lifecycleStateLabels = { passed: 'Validée', failed: 'Échec', unknown: 'Inconnue', 'acknowledgement-required': 'Confirmation requise' } as const
const lifecycleService = computed(() => services.value.find((item) => item.id === lifecycleServiceId.value))
const lifecycleOperations = computed(() => (lifecycleService.value?.operations ?? []).filter((item): item is 'install' | 'reconfigure' | 'remove' => ['install', 'reconfigure', 'remove'].includes(item) && !(item === 'install' && lifecycleService.value?.kind === 'dynamic')))
const lifecycleRuntimeTargets = computed(() => runtime.value?.entries.filter((entry) => entry.serviceId === lifecycleServiceId.value) ?? [])
const lifecycleCanApprove = computed(() => auth.user?.role === 'admin' && lifecyclePlan.value?.status === 'pending-approval' && lifecyclePlan.value.plan.status === 'reviewable' && lifecycleAcknowledged.value && lifecyclePlan.value.plan.preconditions.every((item) => item.state === 'passed' || (item.code === 'backup-reviewed' && item.state === 'acknowledgement-required' && lifecycleBackupReviewed.value)) && (lifecyclePlan.value.plan.operation !== 'remove' || lifecycleSecondConfirmation.value === 'REMOVE ' + lifecyclePlan.value.plan.serviceId))
function onLifecycleServiceChange() {
  resetLifecyclePlan()
  const available = lifecycleService.value?.operations.filter((item): item is 'install' | 'reconfigure' | 'remove' => ['install', 'reconfigure', 'remove'].includes(item) && !(item === 'install' && lifecycleService.value?.kind === 'dynamic')) ?? []
  if (!available.includes(lifecycleOperation.value)) lifecycleOperation.value = available[0] ?? 'install'
}
function resetLifecyclePlan() {
  if (preflightTimer) clearTimeout(preflightTimer)
  preflightTimer = undefined
  lifecyclePreflight.value = null
  preflightLoading.value = false
  preflightError.value = ''
  lifecyclePlan.value = null
  lifecycleError.value = ''
  lifecycleAcknowledged.value = false
  lifecycleBackupReviewed.value = false
  lifecycleSecondConfirmation.value = ''
  reconciliationRecords.value = []
  reconciliationReceiptText.value = ''
  reconciliationError.value = ''
}
async function loadLifecycleReconciliation() {
  const plan = lifecyclePlan.value
  if (!plan) return
  reconciliationLoading.value = true
  reconciliationError.value = ''
  try {
    const response = await api.get<{ records: HisReconciliationRecord[] }>('/his/plans/' + encodeURIComponent(plan._id) + '/reconciliation')
    if (lifecyclePlan.value?._id === plan._id) reconciliationRecords.value = response.data.records
  } catch (e) {
    reconciliationError.value = apiError(e, 'Impossible de charger l’historique de réconciliation.')
  } finally {
    reconciliationLoading.value = false
  }
}
async function submitLifecycleReconciliation() {
  const plan = lifecyclePlan.value
  if (!plan || auth.user?.role !== 'admin' || reconciliationSubmitting.value || !reconciliationReceiptText.value.trim()) return
  reconciliationSubmitting.value = true
  reconciliationError.value = ''
  try {
    const receipt: unknown = JSON.parse(reconciliationReceiptText.value)
    await api.post('/his/plans/' + encodeURIComponent(plan._id) + '/reconciliation', { receipt, decision: reconciliationDecision.value })
    reconciliationReceiptText.value = ''
    await loadLifecycleReconciliation()
  } catch (e) {
    reconciliationError.value = e instanceof SyntaxError
      ? 'Le reçu doit être un JSON valide.'
      : apiError(e, 'Décision de réconciliation refusée.')
  } finally {
    reconciliationSubmitting.value = false
  }
}
const preflightIsPending = computed(() => Boolean(lifecyclePreflight.value && ['accepted', 'queued', 'running', 'cancel_requested'].includes(lifecyclePreflight.value.status)))
async function pollLifecyclePreflight(planId: string, operationId: string, attempt = 0) {
  if (!viewActive || lifecyclePlan.value?._id !== planId) return
  if (attempt >= 45) {
    preflightError.value = 'Délai dépassé : le préflight HIS reste en cours.'
    preflightLoading.value = false
    return
  }
  try {
    const response = await api.get<{ operation: HisV2PreflightOperation }>('/his/plans/' + encodeURIComponent(planId) + '/preflight/' + encodeURIComponent(operationId))
    if (lifecyclePlan.value?._id !== planId) return
    lifecyclePreflight.value = response.data.operation
    if (preflightIsPending.value) {
      preflightTimer = setTimeout(() => void pollLifecyclePreflight(planId, operationId, attempt + 1), 2000)
    } else {
      preflightLoading.value = false
    }
  } catch (e) {
    preflightError.value = apiError(e, 'Impossible de consulter le préflight SWAG.')
    preflightLoading.value = false
  }
}
async function startLifecyclePreflight() {
  const plan = lifecyclePlan.value
  if (!plan || auth.user?.role !== 'admin' || plan.status !== 'approved' || plan.plan.serviceId !== 'swag' || plan.plan.operation !== 'reconfigure' || preflightLoading.value) return
  if (preflightTimer) clearTimeout(preflightTimer)
  preflightTimer = undefined
  preflightLoading.value = true
  preflightError.value = ''
  lifecyclePreflight.value = null
  try {
    const response = await api.post<{ operation: HisV2PreflightOperation }>('/his/plans/' + encodeURIComponent(plan._id) + '/preflight', {})
    lifecyclePreflight.value = response.data.operation
    if (preflightIsPending.value) void pollLifecyclePreflight(plan._id, response.data.operation.operationId)
    else preflightLoading.value = false
  } catch (e) {
    preflightError.value = apiError(e, 'Impossible de lancer le préflight SWAG.')
    preflightLoading.value = false
  }
}
async function createLifecyclePlan() {
  if (!lifecycleService.value || lifecycleLoading.value) return
  if (preflightTimer) clearTimeout(preflightTimer)
  preflightTimer = undefined
  lifecyclePreflight.value = null
  preflightLoading.value = false
  preflightError.value = ''
  lifecycleLoading.value = true
  lifecycleError.value = ''
  try {
    let target: { serverId: string; guestType: 'ct' | 'vm'; guestId: number; instanceId: string }
    if (lifecycleOperation.value === 'install') {
      const service = lifecycleService.value
      const parent = service.kind === 'embedded' ? services.value.find((item) => (item.kind === 'ct' || item.kind === 'vm') && item.guestId === service.guestId) : undefined
      const guestType = service.kind === 'ct' || service.kind === 'vm' ? service.kind : parent?.kind === 'vm' ? 'vm' : 'ct'
      if (!lifecycleServerId.value || !service.guestId) throw new Error('Choisis un serveur et un service avec un identifiant d’invité défini.')
      target = { serverId: lifecycleServerId.value, guestType, guestId: service.guestId, instanceId: service.id + ':planned' }
    } else {
      const [serverId, instanceId] = lifecycleRuntimeIdentity.value.split('|')
      const entry = lifecycleRuntimeTargets.value.find((item) => item.guest.serverId === serverId && item.instanceId === instanceId)
      if (!entry) throw new Error('Choisis une instance runtime exacte.')
      target = { serverId, guestType: entry.guest.type, guestId: entry.guest.id, instanceId: entry.instanceId }
    }
    const intent = { schemaVersion: 1, intentId: crypto.randomUUID(), serviceId: lifecycleServiceId.value, operation: lifecycleOperation.value, target, parameters: {} }
    const response = await api.post<{ plan: HisLifecyclePlan }>('/his/plans', { idempotencyKey: crypto.randomUUID(), intent })
    lifecyclePlan.value = response.data.plan
    await loadLifecycleReconciliation()
  } catch (e) {
    lifecycleError.value = e instanceof Error && e.message.startsWith('Choisis') ? e.message : apiError(e, t('Impossible de construire le plan de cycle de vie.'))
  } finally {
    lifecycleLoading.value = false
  }
}
async function approveLifecyclePlan() {
  const plan = lifecyclePlan.value
  if (!plan || !lifecycleCanApprove.value || lifecycleLoading.value) return
  lifecycleLoading.value = true
  lifecycleError.value = ''
  try {
    const response = await api.post<{ plan: HisLifecyclePlan }>('/his/plans/' + encodeURIComponent(plan._id) + '/approve', {
      planDigest: plan.planDigest,
      acknowledgeRisks: true,
      ...(plan.plan.operation === 'remove' ? { backupReviewed: lifecycleBackupReviewed.value, secondConfirmation: lifecycleSecondConfirmation.value } : {}),
    })
    lifecyclePlan.value = response.data.plan
    await loadLifecycleReconciliation()
  } catch (e) {
    lifecycleError.value = apiError(e, t('Approbation refusée.'))
  } finally {
    lifecycleLoading.value = false
  }
}
async function closeLifecyclePlan(action: 'reject' | 'cancel') {
  const plan = lifecyclePlan.value
  if (!plan || lifecycleLoading.value) return
  lifecycleLoading.value = true
  lifecycleError.value = ''
  try {
    const response = await api.post<{ plan: HisLifecyclePlan }>('/his/plans/' + encodeURIComponent(plan._id) + '/' + action, {})
    lifecyclePlan.value = response.data.plan
    await loadLifecycleReconciliation()
  } catch (e) {
    lifecycleError.value = apiError(e, t('Impossible de clôturer le plan.'))
  } finally {
    lifecycleLoading.value = false
  }
}

const selectedServices = ref<string[]>([])
const mapsAuth = ref<'none' | 'basic' | 'authelia' | 'auto'>('none')
const authEnabled = ref(false)
const dnsEnabled = ref(false)
const dnsForWireguard = ref(false)
const simulation = ref<HisSimulation | null>(null)
const simulationLoading = ref(false)
const simulationError = ref('')
function serviceName(id: string) {
  return services.value.find((service) => service.id === id)?.name ?? id
}
async function runSimulation() {
  if (!selectedServices.value.length || simulationLoading.value) return
  simulationLoading.value = true
  simulationError.value = ''
  simulation.value = null
  try {
    const response = await api.post<HisSimulation>('/his/simulate', {
      selected: selectedServices.value,
      options: { mapsAuth: mapsAuth.value, authEnabled: authEnabled.value, dnsEnabled: dnsEnabled.value, dnsForWireguard: dnsForWireguard.value },
    })
    simulation.value = response.data
  } catch (e) {
    simulationError.value = apiError(e, t('Impossible de calculer le plan HIS.'))
  } finally {
    simulationLoading.value = false
  }
}
const riskLabels: Record<HisService['risk'], string> = {
  low: 'Faible',
  moderate: 'Modéré',
  high: 'Élevé',
  destructive: 'Destructif',
}
function serviceInventory(serviceId: string) {
  return inventory.value?.services.find((item) => item.serviceId === serviceId)
}
function routeGuestMappingSummary(serviceId: string | null) {
  const service = serviceId ? serviceInventory(serviceId) : undefined
  const mapping = buildHisRouteGuestMapping({
    serviceId,
    inventoryCoverage: inventory.value?.coverage ?? 'unavailable',
    ...(service ? { service } : {}),
  })
  if (mapping.status === 'matched') {
    const guest = mapping.guests[0]
    return guest ? `${guest.serverName} · ${guest.node} · ${guest.type.toUpperCase()} ${guest.vmid}` : t('Correspondance invité inconnue')
  }
  if (mapping.status === 'ambiguous') return t('Plusieurs invités possibles')
  if (mapping.status === 'absent') return t('Invité absent de l’inventaire')
  if (mapping.status === 'unassigned') return t('Service de route non attribué')
  return t('Correspondance invité inconnue')
}
function routeCertificateMappingSummary(route: { domain: string; certificateCoverage: 'covered' | 'not_covered' | 'unknown' }, routeInventory: { status: 'complete' | 'partial' | 'unavailable'; certificates: Array<{ name: string; domains?: string[] }> }) {
  const mapping = buildHisRouteCertificateMapping({
    domain: route.domain,
    coverage: route.certificateCoverage,
    inventoryStatus: routeInventory.status,
    certificates: routeInventory.certificates,
  })
  if (mapping.status === 'matched') return `${t('Certificat associé')} : ${mapping.certificates[0]?.name ?? ''}`
  if (mapping.status === 'ambiguous') return t('Plusieurs certificats possibles')
  if (mapping.status === 'not-covered') return t('Route sans certificat couvrant')
  return t('Association certificat inconnue')
}
function routeConsistencySummary(route: { domain: string; serviceId: string | null; dnsStatus: 'resolved' | 'unresolved' | 'unknown'; certificateCoverage: 'covered' | 'not_covered' | 'unknown' }, routeInventory: { status: 'complete' | 'partial' | 'unavailable'; certificates: Array<{ name: string; domains?: string[] }> }) {
  const guestService = route.serviceId ? serviceInventory(route.serviceId) : undefined
  const guestMapping = buildHisRouteGuestMapping({
    serviceId: route.serviceId,
    inventoryCoverage: inventory.value?.coverage ?? 'unavailable',
    ...(guestService ? { service: guestService } : {}),
  })
  const certificateMapping = buildHisRouteCertificateMapping({
    domain: route.domain,
    coverage: route.certificateCoverage,
    inventoryStatus: routeInventory.status,
    certificates: routeInventory.certificates,
  })
  return buildHisRouteConsistencyFindings({
    domain: route.domain,
    serviceId: route.serviceId,
    dnsStatus: route.dnsStatus,
    guestMappingStatus: guestMapping.status,
    certificateCoverage: route.certificateCoverage,
    certificateMappingStatus: certificateMapping.status,
  }).map((finding) => t({
    'dns-unresolved': 'DNS non résolu',
    'dns-unknown': 'DNS à vérifier',
    'route-unassigned': 'Route non attribuée',
    'guest-absent': 'Invité absent',
    'guest-ambiguous': 'Invités ambigus',
    'guest-unknown': 'Invité à vérifier',
    'tls-not-covered': 'Certificat non couvrant',
    'tls-unknown': 'Couverture TLS à vérifier',
    'tls-certificate-ambiguous': 'Certificat ambigu',
    'tls-certificate-unknown': 'Certificat à vérifier',
  }[finding.code])).join(' · ')
}
async function copyRouteDiagnostic(route: { domain: string; serviceId: string | null; dnsStatus: 'resolved' | 'unresolved' | 'unknown'; certificateCoverage: 'covered' | 'not_covered' | 'unknown' }, routeInventory: { status: 'complete' | 'partial' | 'unavailable'; certificates: Array<{ name: string; domains?: string[] }> }, job: HisStatusJob, format: 'markdown' | 'json' = 'markdown') {
  const observation = job.result?.result
  if (!observation) return
  const guestService = route.serviceId ? serviceInventory(route.serviceId) : undefined
  const guestMapping = buildHisRouteGuestMapping({
    serviceId: route.serviceId,
    inventoryCoverage: inventory.value?.coverage ?? 'unavailable',
    ...(guestService ? { service: guestService } : {}),
  })
  const certificateMapping = buildHisRouteCertificateMapping({
    domain: route.domain,
    coverage: route.certificateCoverage,
    inventoryStatus: routeInventory.status,
    certificates: routeInventory.certificates,
  })
  const findings = buildHisRouteConsistencyFindings({
    domain: route.domain,
    serviceId: route.serviceId,
    dnsStatus: route.dnsStatus,
    guestMappingStatus: guestMapping.status,
    certificateCoverage: route.certificateCoverage,
    certificateMappingStatus: certificateMapping.status,
  })
  const report = buildHisRouteDiagnosticReport({
    domain: route.domain,
    observedAt: observation.observedAt,
    nowMs: Date.now(),
    maxAgeMs: 5 * 60_000,
    sourceJobId: job.jobId,
    findings,
    evidence: {
      dns: route.dnsStatus,
      guestMapping: guestMapping.status,
      certificateCoverage: route.certificateCoverage,
      certificateMapping: certificateMapping.status,
      proxmoxInventory: inventory.value?.coverage ?? 'unavailable',
      certificateInventory: routeInventory.status,
    },
    evidenceLimits: [
      'La résolution DNS provient du résolveur de l’hôte Proxmox, pas des réseaux clients.',
      'Les SAN exposés sont bornés par la sonde ; une absence de correspondance ne prouve pas une absence de certificat.',
      `Couverture de l’inventaire certificats : ${routeInventory.status}.`,
      `Couverture de l’inventaire Proxmox : ${inventory.value?.coverage ?? 'unavailable'}.`,
    ],
  })
  const key = `${job.jobId}:${route.domain}:${format}`
  routeDiagnosticErrors.value[key] = ''
  try {
    await navigator.clipboard.writeText(format === 'json' ? buildHisRouteDiagnosticJson(report) : buildHisRouteDiagnosticMarkdown(report))
    routeDiagnosticCopied.value[key] = true
  } catch {
    routeDiagnosticErrors.value[key] = t('Impossible de copier le dossier de diagnostic.')
  }
}
function previewServiceBackupRestore(service: HisService, target: HisBackupTargetResult, archive: HisBackupArchive) {
  const preview = buildHisBackupRestorePreview({
    serviceId: service.id,
    serviceName: service.name,
    backupScope: service.backupScope,
    restoreNotes: service.restoreNotes,
    target: { serverId: target.serverId, node: target.node, type: target.type, vmid: target.vmid },
    archive: { volid: archive.volid, ...(archive.ctime !== undefined ? { ctime: archive.ctime } : {}), ...(archive.size !== undefined ? { size: archive.size } : {}), ...(archive.vmid !== undefined ? { vmid: archive.vmid } : {}), ...(archive.format ? { format: archive.format } : {}) },
    ...(backupPolicies.value[service.id] ? { retentionPolicy: { enabled: backupPolicies.value[service.id].enabled, maxAgeDays: backupPolicies.value[service.id].maxAgeDays, minimumArchives: backupPolicies.value[service.id].minimumArchives, ...(backupPolicies.value[service.id].updatedAt ? { updatedAt: backupPolicies.value[service.id].updatedAt } : {}) } } : {}),
    archiveCount: target.backups.length,
    ...(backupCoverageObservedAt.value[service.id] ? { sourceObservedAt: backupCoverageObservedAt.value[service.id] } : {}),
  })
  backupRestorePreviews.value = { ...backupRestorePreviews.value, [preview.id]: preview }
}
async function copyBackupRestoreRunbook(preview: HisBackupRestorePreview) {
  backupRestoreRunbookErrors.value[preview.id] = ''
  backupRestoreRunbookCopied.value[preview.id] = false
  const service = services.value.find((item) => item.id === preview.serviceId)
  const target = backupCoverageResults.value[preview.serviceId]?.find((item) =>
    item.serverId === preview.target.serverId && item.node === preview.target.node
    && item.type === preview.target.type && item.vmid === preview.target.vmid,
  )
  const archive = target?.backups.find((item) => item.volid === preview.archive.volid)
  if (!service || !target || target.error || !archive) {
    backupRestoreRunbookErrors.value[preview.id] = t('La source a changé ou n’est plus disponible. Rechargez les archives et recréez la prévisualisation.')
    return
  }
  const policy = backupPolicies.value[service.id]
  const currentInput = {
    serviceId: service.id,
    serviceName: service.name,
    backupScope: service.backupScope,
    restoreNotes: service.restoreNotes,
    target: { serverId: target.serverId, node: target.node, type: target.type, vmid: target.vmid },
    archive: { volid: archive.volid, ...(archive.ctime !== undefined ? { ctime: archive.ctime } : {}), ...(archive.size !== undefined ? { size: archive.size } : {}), ...(archive.vmid !== undefined ? { vmid: archive.vmid } : {}), ...(archive.format ? { format: archive.format } : {}) },
    ...(policy ? { retentionPolicy: { enabled: policy.enabled, maxAgeDays: policy.maxAgeDays, minimumArchives: policy.minimumArchives, ...(policy.updatedAt ? { updatedAt: policy.updatedAt } : {}) } } : {}),
    archiveCount: target.backups.length,
    ...(backupCoverageObservedAt.value[service.id] ? { sourceObservedAt: backupCoverageObservedAt.value[service.id] } : {}),
  }
  if (!isHisBackupRestorePreviewFresh(preview)) {
    backupRestoreRunbookErrors.value[preview.id] = t('Les données de sauvegarde ont plus de cinq minutes. Rechargez les archives et recréez la prévisualisation.')
    return
  }
  if (!isHisBackupRestorePreviewCurrent(preview, currentInput)) {
    backupRestoreRunbookErrors.value[preview.id] = t('Les archives ou la politique ont changé depuis cette prévisualisation. Rechargez les archives et recréez le dossier.')
    return
  }
  try {
    await navigator.clipboard.writeText(buildHisBackupRestoreRunbook(preview))
    backupRestoreRunbookCopied.value[preview.id] = true
  } catch {
    backupRestoreRunbookErrors.value[preview.id] = t('Impossible de copier le dossier de restauration.')
  }
}
function backupAssessmentStatusLabel(status: string) {
  const labels: Record<string, string> = locale.value === 'en' ? {
    matched: 'Match', mismatch: 'Mismatch', unknown: 'Unknown', valid: 'Valid', missing: 'Missing',
    invalid: 'Invalid', disabled: 'Disabled', unconfigured: 'Not configured', compatible: 'Compatible', incompatible: 'Incompatible',
    'within-policy': 'Within policy', 'beyond-policy': 'Beyond policy',
    'policy-unconfigured': 'Policy not configured', 'policy-disabled': 'Policy disabled', 'invalid-policy': 'Invalid policy', 'meets-policy': 'Meets policy', 'below-policy': 'Below policy',
  } : {
    matched: 'Correspondance', mismatch: 'Incohérence', unknown: 'Inconnu', valid: 'Valide', missing: 'Manquant',
    invalid: 'Invalide', disabled: 'Désactivée', unconfigured: 'Non configurée', compatible: 'Compatible', incompatible: 'Incompatible',
    'within-policy': 'Conforme', 'beyond-policy': 'Hors seuil',
    'policy-unconfigured': 'Politique non configurée', 'policy-disabled': 'Politique désactivée', 'invalid-policy': 'Politique invalide', 'meets-policy': 'Seuil atteint', 'below-policy': 'Insuffisant',
  }
  return labels[status] ?? status
}
function backupTargetSummary(target: HisBackupTargetResult) {
  if (target.error || !target.backups.length) return ''
  const timestamps = target.backups.map((archive) => archive.ctime).filter((value): value is number => Number.isFinite(value) && (value as number) > 0)
  const latest = timestamps.length ? Math.max(...timestamps) : undefined
  const ageDays = latest === undefined ? undefined : Math.floor((Date.now() / 1000 - latest) / 86_400)
  const totalBytes = target.backups.reduce((sum, archive) => sum + (Number.isFinite(archive.size) ? archive.size ?? 0 : 0), 0)
  const parts = [target.backups.length + ' ' + t('archives visibles')]
  parts.push(latest === undefined ? t('Date de dernière archive inconnue') : t('Dernière archive') + ' : ' + new Date(latest * 1000).toLocaleString(locale.value))
  if (ageDays !== undefined && ageDays >= 0) parts.push(t('Âge') + ' : ' + ageDays + ' ' + t('jours'))
  if (totalBytes > 0) parts.push(t('Volume total') + ' : ' + (totalBytes / 1_073_741_824).toFixed(2) + ' GiB')
  return parts.join(' · ')
}
function serviceBackupTargets(service: HisService) {
  if (service.backupTarget === 'dynamic-guest') {
    return serviceRuntimeEntries(service.id).map((entry) => ({
      serverId: entry.guest.serverId,
      serverName: inventory.value?.servers.find((server) => server.id === entry.guest.serverId)?.name ?? entry.guest.serverId,
      node: entry.guest.node ?? '',
      type: entry.guest.type === 'vm' ? 'qemu' as const : 'lxc' as const,
      vmid: entry.guest.id,
    }))
  }
  const matches = serviceInventory(service.id)?.matches ?? []
  return matches.map((match) => ({
    serverId: match.serverId,
    serverName: match.serverName,
    node: match.node,
    type: match.type === 'vm' ? 'qemu' as const : 'lxc' as const,
    vmid: match.vmid,
  }))
}
async function loadServiceBackupCoverage(service: HisService) {
  if (backupCoverageLoading.value[service.id]) return
  const targets = serviceBackupTargets(service).filter((target) => target.node)
  if (!targets.length) {
    backupCoverageErrors.value[service.id] = 'Aucun invité cible exact disponible dans les inventaires.'
    backupCoverageResults.value[service.id] = []
    delete backupCoverageObservedAt.value[service.id]
    return
  }
  backupCoverageLoading.value[service.id] = true
  backupCoverageErrors.value[service.id] = ''
  try {
    const results = await Promise.all(targets.map(async (target): Promise<HisBackupTargetResult> => {
      const key = [target.serverId, target.node, target.type, target.vmid].join('|')
      const label = target.serverName + ' · ' + target.node + ' · ' + target.type.toUpperCase() + ' ' + target.vmid
      try {
        const path = '/proxmox/servers/' + encodeURIComponent(target.serverId) + '/guests/' + encodeURIComponent(target.node) + '/' + target.type + '/' + target.vmid + '/backups'
        const response = await api.get<{ backups: HisBackupArchive[] }>(path)
        return { key, label, serverId: target.serverId, node: target.node, type: target.type, vmid: target.vmid, backups: response.data.backups ?? [] }
      } catch (error) {
        return { key, label, serverId: target.serverId, node: target.node, type: target.type, vmid: target.vmid, backups: [], error: apiError(error, 'Archives indisponibles.') }
      }
    }))
    backupCoverageResults.value[service.id] = results
    backupCoverageObservedAt.value = { ...backupCoverageObservedAt.value, [service.id]: new Date().toISOString() }
    const failures = results.filter((result) => result.error)
    backupCoverageErrors.value[service.id] = failures.length
      ? failures.map((result) => result.label + ' : ' + result.error).join(' · ')
      : ''
  } finally {
    backupCoverageLoading.value[service.id] = false
  }
}
function proxmoxGuestState(status: string) {
  if (status === 'running') return 'En fonctionnement'
  if (status === 'stopped') return 'Arrêté'
  return status
}
async function loadRuntime() {
  runtimeLoading.value = true
  runtimeError.value = ''
  try {
    const response = await api.get<HisRuntimeResponse>('/his/runtime')
    runtime.value = response.data
  } catch (e) {
    runtime.value = null
    runtimeError.value = apiError(e, t('Impossible de récupérer le registre runtime HIS.'))
  } finally {
    runtimeLoading.value = false
  }
}
async function loadInventory() {
  inventoryLoading.value = true
  inventoryError.value = ''
  try {
    const response = await api.get<HisInventory>('/his/inventory')
    inventory.value = response.data
  } catch (e) {
    inventory.value = null
    inventoryError.value = apiError(e, t('Impossible de récupérer l’inventaire Proxmox.'))
  } finally {
    inventoryLoading.value = false
  }
}
async function loadPreprodAttestations() {
  if (auth.user?.role !== 'admin') return
  preprodLoading.value = true
  preprodError.value = ''
  try {
    const response = await api.get<{ attestations: HisPreprodAttestation[] }>('/his/preprod-attestations')
    preprodAttestations.value = response.data.attestations
  } catch (e) {
    preprodError.value = apiError(e, t('Impossible de charger les attestations de préproduction HIS.'))
  } finally {
    preprodLoading.value = false
  }
}
async function decidePreprodAttestation(attestation: HisPreprodAttestation, action: 'approve' | 'reject' | 'revoke') {
  if (auth.user?.role !== 'admin' || preprodSaving.value[attestation.runId]) return
  const prefix = action.toUpperCase()
  const confirmation = (preprodConfirmations.value[attestation.runId] ?? '').trim()
  const expected = prefix + ' ' + attestation.attestationDigest
  if (confirmation !== expected) {
    preprodDecisionErrors.value[attestation.runId] = t('Saisis exactement') + ' ' + expected
    return
  }
  preprodSaving.value[attestation.runId] = true
  preprodDecisionErrors.value[attestation.runId] = ''
  try {
    await api.post(`/his/preprod-attestations/${encodeURIComponent(attestation.runId)}/${action}`, {
      instanceId: attestation.instanceId,
      attestationDigest: attestation.attestationDigest,
      confirmation,
    })
    preprodConfirmations.value[attestation.runId] = ''
    await loadPreprodAttestations()
  } catch (e) {
    preprodDecisionErrors.value[attestation.runId] = apiError(e, t('Impossible de mettre à jour cette attestation.'))
  } finally {
    preprodSaving.value[attestation.runId] = false
  }
}
async function loadPageData() {
  await Promise.all([loadServices(), loadInventory(), loadRuntime(), loadOperatorReviews(), loadOperatorChangeReviews(), loadOperatorChangePlanDrafts(), loadStatusHistory(), loadPreprodAttestations()])
  await loadBackupPolicies()
}
async function loadBackupPolicies() {
  backupPolicyLoadError.value = ''
  try {
    const response = await api.get<{ policies: HisBackupPolicy[] }>('/his/backup-policies')
    const configured = Object.fromEntries(response.data.policies.map((policy) => [policy.serviceId, policy]))
    backupPolicies.value = Object.fromEntries(services.value.map((service) => [service.id, configured[service.id] ?? {
      serviceId: service.id, enabled: true, maxAgeDays: 7, minimumArchives: 2,
    }]))
  } catch (e) {
    backupPolicyLoadError.value = apiError(e, t('Impossible de charger les politiques de sauvegarde.'))
    backupPolicies.value = Object.fromEntries(services.value.map((service) => [service.id, {
      serviceId: service.id, enabled: true, maxAgeDays: 7, minimumArchives: 2,
    }]))
  }
}
async function saveBackupPolicy(serviceId: string) {
  if (auth.user?.role !== 'admin' || backupPolicySaving.value[serviceId]) return
  const policy = backupPolicies.value[serviceId]
  if (!policy) return
  backupPolicySaving.value[serviceId] = true
  backupPolicyErrors.value[serviceId] = ''
  try {
    const response = await api.put<{ policy: HisBackupPolicy }>(`/his/backup-policies/${encodeURIComponent(serviceId)}`, {
      enabled: policy.enabled, maxAgeDays: policy.maxAgeDays, minimumArchives: policy.minimumArchives,
    })
    backupPolicies.value = { ...backupPolicies.value, [serviceId]: response.data.policy }
  } catch (e) {
    backupPolicyErrors.value[serviceId] = apiError(e, t('Impossible d’enregistrer la politique de sauvegarde.'))
  } finally {
    backupPolicySaving.value[serviceId] = false
  }
}
async function loadStatusHistory() {
  statusHistoryError.value = ''
  try {
    const response = await api.get<{ observations: HisStatusObservation[] }>('/his/status-history?limit=20')
    statusHistory.value = response.data.observations
  } catch (e) {
    statusHistory.value = []
    statusHistoryError.value = apiError(e, t('Impossible de charger l’historique des sondes HIS.'))
  }
}
function formatOperatorReviewDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale.value)
}
async function loadOperatorReviews() {
  try {
    const response = await api.get<{ reviews: HisOperatorReview[] }>('/his/operator-reviews')
    operatorReviews.value = Object.fromEntries(response.data.reviews.map((review) => [review.findingId, review]))
  } catch {
    operatorReviews.value = {}
  }
}
async function loadOperatorChangeReviews() {
  try {
    const response = await api.get<{ reviews: HisOperatorChangeReview[] }>('/his/operator-change-reviews')
    operatorChangeReviews.value = Object.fromEntries(response.data.reviews.map((review) => [review.previewId, review]))
  } catch {
    operatorChangeReviews.value = {}
  }
}
async function loadOperatorChangePlanDrafts() {
  try {
    const response = await api.get<{ drafts: HisOperatorChangePlanDraft[] }>('/his/operator-change-plan-drafts')
    operatorChangePlanDrafts.value = response.data.drafts
  } catch {
    operatorChangePlanDrafts.value = []
  }
}
function getOperatorChangePlanForm(previewId: string): HisOperatorChangePlanForm {
  if (!operatorChangePlanForms.value[previewId]) {
    operatorChangePlanForms.value[previewId] = {
      recordName: '', recordType: '', targetValue: '', ttlSeconds: '',
      hostname: '', expectedSans: '', certificateSource: '', challengeMethod: '',
      routeFile: '', serviceId: '', upstreamHost: '', upstreamPort: '',
    }
  }
  return operatorChangePlanForms.value[previewId]
}
async function createOperatorChangePlanDraft(preview: { id: string; kind: HisOperatorChangePlanDraft['kind'] }) {
  if (auth.user?.role !== 'admin' || operatorChangePlanSaving.value[preview.id] || operatorChangeReviews.value[preview.id]?.decision !== 'accepted_for_planning') return
  const form = getOperatorChangePlanForm(preview.id)
  const proposal = preview.kind === 'dns-record-review'
    ? { recordName: form.recordName.trim(), recordType: form.recordType, targetValue: form.targetValue.trim(), ttlSeconds: Number(form.ttlSeconds) }
    : preview.kind === 'tls-san-review'
      ? { hostname: form.hostname.trim(), expectedSans: form.expectedSans.split(',').map((item) => item.trim()).filter(Boolean), certificateSource: form.certificateSource, challengeMethod: form.challengeMethod }
      : { routeFile: form.routeFile.trim(), serviceId: form.serviceId.trim(), upstreamHost: form.upstreamHost.trim(), upstreamPort: Number(form.upstreamPort) }
  operatorChangePlanSaving.value[preview.id] = true
  operatorChangePlanErrors.value[preview.id] = ''
  try {
    await api.post('/his/operator-change-plan-drafts', {
      previewId: preview.id,
      idempotencyKey: `change-plan-${preview.id.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80)}-${Date.now()}`,
      proposal,
    })
    await loadOperatorChangePlanDrafts()
  } catch (e) {
    operatorChangePlanErrors.value[preview.id] = apiError(e, t('Impossible de créer le brouillon de plan.'))
  } finally {
    operatorChangePlanSaving.value[preview.id] = false
  }
}
async function copyOperatorChangePlanRunbook(draft: HisOperatorChangePlanDraft) {
  operatorChangePlanRunbookErrors.value[draft._id] = ''
  operatorChangePlanRunbookCopied.value[draft._id] = false
  try {
    await navigator.clipboard.writeText(buildHisOperatorChangePlanRunbook({
      ...draft,
      sourceJobId: draft.sourceJobId ?? 'Non disponible',
      routeSnapshotDigest: draft.routeSnapshotDigest ?? 'Non disponible',
      sourceObservedAt: draft.sourceObservedAt,
      sourceReviewedAt: draft.sourceReviewedAt,
      staleReason: draft.staleReason,
      staleAt: draft.staleAt,
    }))
    operatorChangePlanRunbookCopied.value[draft._id] = true
  } catch {
    operatorChangePlanRunbookErrors.value[draft._id] = t('Impossible de copier le dossier.')
  }
}
async function decideOperatorChangePlanDraft(draft: HisOperatorChangePlanDraft, decision: 'approve-for-manual-review' | 'reject') {
  if (auth.user?.role !== 'admin' || operatorChangePlanDecisionSaving.value[draft._id]) return
  operatorChangePlanDecisionSaving.value[draft._id] = true
  operatorChangePlanDecisionErrors.value[draft._id] = ''
  try {
    await api.post(`/his/operator-change-plan-drafts/${encodeURIComponent(draft._id)}/decision`, {
      planDigest: draft.planDigest, decision, acknowledgeImpacts: true,
    })
    await loadOperatorChangePlanDrafts()
  } catch (e) {
    operatorChangePlanDecisionErrors.value[draft._id] = apiError(e, t('Impossible d’enregistrer la décision sur le brouillon.'))
  } finally {
    operatorChangePlanDecisionSaving.value[draft._id] = false
  }
}
async function reviewOperatorChangePreview(preview: { id: string; findingId: string; serviceId: string; kind: HisOperatorChangeReview['kind']; evidence: string; sourceJobId: string }, decision: HisOperatorChangeReview['decision']) {
  if (auth.user?.role !== 'admin' || operatorChangeReviewSaving.value[preview.id]) return
  operatorChangeReviewSaving.value[preview.id] = true
  operatorChangeReviewErrors.value[preview.id] = ''
  try {
    const response = await api.post<{ review: HisOperatorChangeReview }>('/his/operator-change-reviews', {
      previewId: preview.id,
      findingId: preview.findingId,
      serviceId: preview.serviceId,
      kind: preview.kind,
      decision,
      evidence: preview.evidence.slice(0, 256),
      sourceJobId: preview.sourceJobId,
    })
    operatorChangeReviews.value = { ...operatorChangeReviews.value, [preview.id]: response.data.review }
  } catch (e) {
    operatorChangeReviewErrors.value[preview.id] = apiError(e, t('Impossible d’enregistrer la décision de prévisualisation.'))
  } finally {
    operatorChangeReviewSaving.value[preview.id] = false
  }
}
async function acknowledgeOperatorFinding(finding: { id: string; severity: 'critical' | 'warning' | 'info'; serviceId: string; message: string; detail?: string; recommendation: string }) {
  if (auth.user?.role !== 'admin' || operatorReviewSaving.value[finding.id]) return
  operatorReviewSaving.value[finding.id] = true
  operatorReviewErrors.value[finding.id] = ''
  try {
    const response = await api.post<{ review: HisOperatorReview }>('/his/operator-reviews', {
      findingId: finding.id,
      severity: finding.severity,
      serviceId: finding.serviceId,
      message: finding.message,
      ...(finding.detail ? { detail: finding.detail.slice(0, 256) } : {}),
      recommendation: finding.recommendation,
    })
    operatorReviews.value = { ...operatorReviews.value, [finding.id]: response.data.review }
  } catch (e) {
    operatorReviewErrors.value[finding.id] = apiError(e, t('Impossible d’enregistrer la revue opérateur.'))
  } finally {
    operatorReviewSaving.value[finding.id] = false
  }
}
async function loadServices() {
  loading.value = true
  error.value = ''
  try {
    const response = await api.get<{ executionReady: boolean; executionMessage: string; statusReady: boolean; statusMessage: string; agent: { available: boolean; services: string[] }; services: HisService[] }>('/his/services')
    services.value = response.data.services
    executionReady.value = response.data.executionReady
    executionMessage.value = response.data.executionMessage
    statusReady.value = response.data.statusReady
    statusMessage.value = response.data.statusMessage
    statusServices.value = response.data.agent?.services ?? []
  } catch (e) {
    statusReady.value = false
    statusServices.value = []
    error.value = apiError(e, t('Impossible de charger le catalogue HIS.'))
  } finally {
    loading.value = false
  }
}
function guestLabel(service: HisService) {
  if (service.kind === 'dynamic') return 'Identifiants attribués à la demande'
  if (service.kind === 'host') return 'Hôte Proxmox'
  if (service.kind === 'embedded') return service.guestId ? 'Intégré · invité ' + service.guestId : 'Intégré'
  if (service.guestId) return (service.kind === 'vm' ? 'VM ' : 'CT ') + service.guestId
  return 'Non défini'
}
function canQueryStatus(service: HisService) {
  return auth.user?.role === 'admin' && statusReady.value && statusServiceIds.has(service.id) && statusServices.value.includes(service.id)
}
function routesForService(serviceId: string) {
  const inventory = statusJobs.value.swag?.result?.result.routeInventory
  return inventory?.routes?.filter((route) => route.serviceId === serviceId) ?? []
}
async function queryStatus(service: HisService) {
  if (!canQueryStatus(service) || statusLoading.value[service.id]) return
  statusLoading.value[service.id] = true
  statusErrors.value[service.id] = ''
  try {
    const response = await api.post<{ job: HisStatusJob }>('/his/services/' + encodeURIComponent(service.id) + '/status', {})
    statusJobs.value[service.id] = response.data.job
    void pollStatus(service.id, response.data.job.jobId)
  } catch (e) {
    statusErrors.value[service.id] = apiError(e, t('Impossible de lancer la sonde de statut.'))
    statusLoading.value[service.id] = false
  }
}
async function pollStatus(serviceId: string, jobId: string, attempt = 0) {
  if (!viewActive) return
  if (attempt >= 90) {
    statusErrors.value[serviceId] = 'Délai dépassé : la tâche HIS est toujours en cours.'
    statusLoading.value[serviceId] = false
    return
  }
  try {
    const response = await api.get<{ job: HisStatusJob }>('/his/jobs/' + encodeURIComponent(jobId) + '?serviceId=' + encodeURIComponent(serviceId))
    const job = response.data.job
    statusJobs.value[serviceId] = job
    if (job.status === 'succeeded' || job.status === 'failed') {
      statusLoading.value[serviceId] = false
      if (job.status === 'succeeded') void loadStatusHistory()
      return
    }
    // Back off gently, and do not spend attempts (or requests) while the tab is hidden.
    const hidden = typeof document !== 'undefined' && document.hidden
    const delay = hidden ? 5000 : Math.min(1000 + attempt * 250, 3000)
    const timer = setTimeout(() => {
      pollTimers.delete(serviceId)
      void pollStatus(serviceId, jobId, hidden ? attempt : attempt + 1)
    }, delay)
    pollTimers.set(serviceId, timer)
  } catch (e) {
    statusErrors.value[serviceId] = apiError(e, t('Impossible de récupérer le résultat de la sonde.'))
    statusLoading.value[serviceId] = false
  }
}
type HisTab = 'catalog' | 'state' | 'versions' | 'operations'
const tabs: { id: HisTab; label: string }[] = [
  { id: 'catalog', label: 'Catalogue' },
  { id: 'state', label: 'État et diagnostic' },
  { id: 'versions', label: 'Versions' },
  { id: 'operations', label: 'Opérations' },
]
const route = useRoute()
const router = useRouter()
const tab = computed<HisTab>(() => tabs.find((item) => item.id === route.query.tab)?.id ?? 'catalog')
function selectTab(id: HisTab) {
  void router.replace({ query: { ...route.query, tab: id } })
}
onMounted(() => void loadPageData())
onUnmounted(() => {
  viewActive = false
  for (const timer of pollTimers.values()) clearTimeout(timer)
  pollTimers.clear()
  if (preflightTimer) clearTimeout(preflightTimer)
})
</script>

<template>
<main class="dashboard">
  <header class="topbar">
    <div>
      <p class="eyebrow">{{ t("PROXUI / GESTION DES SERVICES") }}</p>
      <h1>{{ t("Catalogue HIS") }}</h1>
      <p class="muted">{{ t("Services et composants gérés par l’installateur HIS sur ton infrastructure.") }}</p>
    </div>
    <div class="topbar-actions">
      
      
      
      
      <button class="text-button" @click="loadPageData" :disabled="loading || inventoryLoading">{{ t(loading || inventoryLoading ? 'Chargement…' : 'Actualiser') }}</button></div>
  </header>

  <div class="his-tabs" role="tablist">
    <button v-for="item in tabs" :key="item.id" type="button" role="tab" :aria-selected="tab === item.id" :class="{ active: tab === item.id }" @click="selectTab(item.id)">{{ t(item.label) }}</button>
  </div>

  <section v-show="tab === 'catalog'" class="welcome-card">
    <div>
      <p class="eyebrow">{{ t("INTÉGRATION HIS") }}</p>
      <h2>{{ services.length }} composants référencés</h2>
      <p class="muted">{{ t("Le catalogue décrit les possibilités connues de HIS. Il ne lance aucune commande.") }}</p>
    </div>
    <span class="role-label">{{ t(statusReady ? 'Sondes de statut actives' : 'Lecture seule') }}</span>
  </section>

  <p v-if="!statusReady" class="notice" role="status">
    {{ statusMessage || t('Agent HIS non configuré : les sondes de statut restent désactivées.') }}
    {{ executionMessage }}
  </p>
  <p v-else class="notice" role="status">{{ statusMessage }} Les opérations d’installation, reconfiguration et suppression restent désactivées.</p>
  <div v-show="tab === 'versions'"><HisVersionSourcesPanel /><HisCatalogComparisonPanel /></div>
  <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>
  <section v-show="tab === 'operations'" v-if="auth.user?.role === 'admin'" class="panel his-preprod-panel">
    <div class="section-heading">
      <div><p class="eyebrow">{{ t('SÉCURITÉ DES AGENTS HIS') }}</p><h2>{{ t('Attestations de préproduction') }}</h2></div>
      <div class="operator-diagnostic-counts">
        <span class="role-label">{{ preprodAttestations.length }} {{ t('dossiers') }}</span>
        <button class="text-button" :disabled="preprodLoading" @click="loadPreprodAttestations">{{ t(preprodLoading ? 'Chargement…' : 'Actualiser') }}</button>
      </div>
    </div>
    <p class="muted">{{ t('Seuls les dossiers signés par un runner Ed25519 approuvé peuvent être soumis. Vérifie les preuves indépendamment avant de confirmer une décision. L’approbation ne donne aucun droit d’exécution mutatrice.') }}</p>
    <p v-if="preprodError" class="status-error" role="alert">{{ preprodError }}</p>
    <p v-else-if="!preprodLoading && !preprodAttestations.length" class="muted">{{ t('Aucune attestation reçue. Configure un runner de préproduction approuvé et soumets son manifeste signé.') }}</p>
    <article v-for="attestation in preprodAttestations" :key="attestation.runId" class="his-preprod-card">
      <div class="his-preprod-heading">
        <div>
          <strong>{{ attestation.instanceId }} · {{ attestation.target.guestType.toUpperCase() }} {{ attestation.target.guestId }}</strong>
          <small class="muted">{{ t('Run') }} {{ attestation.runId }} · {{ formatOperatorReviewDate(attestation.createdAt) }}</small>
        </div>
        <span class="status-chip" :class="'status-' + (attestation.status === 'approved' ? 'succeeded' : attestation.status === 'rejected' || attestation.status === 'revoked' ? 'failed' : 'queued')">{{ t(attestation.status) }}</span>
      </div>
      <div class="his-preprod-meta">
        <span>HIS {{ attestation.agentVersion }} · Proxmox {{ attestation.proxmoxVersion }} · {{ t('Protocole') }} {{ attestation.protocolVersion }}</span>
        <span>{{ t('Runner approuvé') }} : {{ attestation.runnerKeyId }}</span>
        <span>{{ t('Empreinte clé agent') }} : <code>{{ attestation.keyFingerprint }}</code></span>
        <span>{{ t('Digest du dossier') }} : <code>{{ attestation.attestationDigest }}</code></span>
        <span v-if="attestation.expiresAt">{{ t('Expire le') }} {{ formatOperatorReviewDate(attestation.expiresAt) }}</span>
      </div>
      <details>
        <summary>{{ t('Résultats des 16 contrôles') }}</summary>
        <ul class="his-preprod-checks">
          <li v-for="check in attestation.checks" :key="check.id">
            <span>{{ check.id }}</span>
            <span class="status-chip" :class="check.status === 'passed' ? 'status-succeeded' : 'status-failed'">{{ t(check.status) }}</span>
            <code>{{ check.evidenceDigest }}</code>
          </li>
        </ul>
      </details>
      <div v-if="attestation.status === 'submitted' || attestation.status === 'approved'" class="his-preprod-decision">
        <label :for="'preprod-confirm-' + attestation.runId">{{ t('Confirmation exacte') }}</label>
        <input :id="'preprod-confirm-' + attestation.runId" v-model="preprodConfirmations[attestation.runId]" :placeholder="(attestation.status === 'submitted' ? 'APPROVE ' : 'REVOKE ') + attestation.attestationDigest" autocomplete="off" spellcheck="false" />
        <div class="operator-change-review-actions">
          <template v-if="attestation.status === 'submitted'">
            <button class="text-button" :disabled="preprodSaving[attestation.runId]" @click="decidePreprodAttestation(attestation, 'approve')">{{ t('Approuver') }}</button>
            <button class="text-button" :disabled="preprodSaving[attestation.runId]" @click="decidePreprodAttestation(attestation, 'reject')">{{ t('Rejeter') }}</button>
          </template>
          <button v-else class="text-button" :disabled="preprodSaving[attestation.runId]" @click="decidePreprodAttestation(attestation, 'revoke')">{{ t('Révoquer la confiance') }}</button>
        </div>
        <small v-if="preprodDecisionErrors[attestation.runId]" class="status-error" role="alert">{{ preprodDecisionErrors[attestation.runId] }}</small>
      </div>
    </article>
  </section>
  <section v-show="tab === 'state'" class="panel his-status-history">
    <div class="section-heading">
      <div><p class="eyebrow">{{ t('SUPERVISION HIS') }}</p><h2>{{ t('Historique des sondes') }}</h2></div>
      <span class="role-label">{{ statusHistory.length }} {{ t('observations') }}</span>
    </div>
    <div v-if="statusHistory.length" class="his-transition-panel">
      <h3>{{ t('Transitions détectées') }}</h3>
      <ul v-if="statusTransitions.length" class="his-transition-list">
        <li v-for="transition in statusTransitions" :key="transition.id">
          <strong>{{ t(transition.serviceId) }} · {{ t(transition.fromState) }} → {{ t(transition.toState) }}</strong>
          <small class="muted">{{ formatOperatorReviewDate(transition.observedAt) }} · {{ t('Invité') }} {{ transition.guestId }}</small>
          <small v-if="transition.componentChanges.length" class="muted">{{ transition.componentChanges.map((change) => change.name + ': ' + t(change.fromState) + ' → ' + t(change.toState)).join(' · ') }}</small>
        </li>
      </ul>
      <p v-else class="muted">{{ t('Aucun changement d’état détecté dans les observations conservées.') }}</p>
    </div>
    <p v-if="statusHistoryError" class="status-error" role="alert">{{ statusHistoryError }}</p>
    <p v-else-if="!statusHistory.length" class="muted">{{ t('Aucune observation persistée pour le moment. Lance une sonde de statut pour alimenter cet historique.') }}</p>
    <ul v-else class="his-status-history-list">
      <li v-for="observation in statusHistory" :key="observation.jobId">
        <div class="his-history-main">
          <strong>{{ t(observation.serviceId) }} · {{ t(observation.state) }}</strong>
          <small class="muted">{{ formatOperatorReviewDate(observation.observedAt) }} · {{ t(observation.guestId ? 'Invité' : 'Service') }} {{ observation.guestId }}</small>
          <small v-if="observation.components.length" class="muted">{{ observation.components.map((component) => component.name + ': ' + t(component.state)).join(' · ') }}</small>
        </div>
        <div v-if="observation.routeInventoryStatus" class="his-history-meta">
          <span>{{ observation.routeCount ?? 0 }} {{ t('routes') }}</span>
          <span v-if="observation.uncoveredRouteCount">{{ observation.uncoveredRouteCount }} {{ t('non couvertes') }}</span>
          <span v-if="observation.unknownRouteCount">{{ observation.unknownRouteCount }} {{ t('inconnues') }}</span>
          <span v-if="observation.unresolvedDnsRouteCount">{{ observation.unresolvedDnsRouteCount }} {{ t('DNS non résolus') }}</span>
          <span v-if="observation.unknownDnsRouteCount">{{ observation.unknownDnsRouteCount }} {{ t('DNS inconnus') }}</span>
          <span v-if="observation.expiredCertificateCount">{{ observation.expiredCertificateCount }} {{ t('certificats expirés') }}</span>
        </div>
      </li>
    </ul>
  </section>
  <section v-show="tab === 'state'" v-if="hasOperatorObservations" class="panel his-operator-diagnostics">
    <div class="section-heading">
      <div><p class="eyebrow">{{ t('AIDE À L’EXPLOITATION') }}</p><h2>{{ t('Diagnostic opérateur') }}</h2></div>
      <div class="operator-diagnostic-counts">
        <span v-if="operatorSeverityCounts.critical" class="status-chip status-failed">{{ operatorSeverityCounts.critical }} {{ t('critique(s)') }}</span>
        <span v-if="operatorSeverityCounts.warning" class="status-chip status-queued">{{ operatorSeverityCounts.warning }} {{ t('alerte(s)') }}</span>
        <span v-if="operatorSeverityCounts.info" class="status-chip">{{ operatorSeverityCounts.info }} {{ t('information(s)') }}</span>
      </div>
    </div>
    <p class="muted">{{ t('Analyse locale des dernières sondes et consultations d’archives. Ce diagnostic ne lance aucune action et ne remplace pas une supervision continue.') }} {{ t('Un constat examiné reste visible tant que la condition détectée persiste.') }}</p>
    <ul v-if="operatorFindings.length" class="operator-finding-list">
      <li v-for="finding in operatorFindings" :key="finding.id" :class="'finding-' + finding.severity">
        <div><strong>{{ t(finding.message) }}</strong><small v-if="finding.detail" class="muted">{{ finding.detail }}</small><small class="muted">{{ t(finding.recommendation) }}</small></div>
        <div class="operator-finding-actions">
          <span class="role-label">{{ t(finding.serviceId) }}</span>
          <span v-if="isHisOperatorFindingReviewed(finding, operatorReviews[finding.id])" class="operator-review-status"><span class="status-chip status-succeeded">{{ t('Examiné') }}</span><small class="muted">{{ t('Examiné le') }} {{ formatOperatorReviewDate(operatorReviews[finding.id].reviewedAt) }}</small></span>
          <button v-else-if="auth.user?.role === 'admin'" class="text-button" :disabled="operatorReviewSaving[finding.id]" @click="acknowledgeOperatorFinding(finding)">{{ t(operatorReviewSaving[finding.id] ? 'Enregistrement…' : 'Marquer comme examiné') }}</button>
          <small v-if="operatorReviewErrors[finding.id]" class="status-error">{{ operatorReviewErrors[finding.id] }}</small>
        </div>
      </li>
    </ul>
    <p v-else class="muted">{{ t('Aucun problème détecté dans les observations disponibles.') }}</p>
    <div v-if="operatorProposals.length" class="operator-proposals">
      <h3>{{ t('Propositions de vérification') }}</h3>
      <p class="muted">{{ t('Pistes préparatoires uniquement : aucune commande, modification ou exécution de plan n’est déclenchée.') }}</p>
      <details v-for="proposal in operatorProposals" :key="proposal.id" class="operator-proposal">
        <summary><strong>{{ t(proposal.title) }}</strong><span class="status-chip" :class="'status-' + (proposal.priority === 'critical' ? 'failed' : proposal.priority === 'warning' ? 'queued' : 'succeeded')">{{ t(proposal.priority === 'critical' ? 'Priorité critique' : proposal.priority === 'warning' ? 'Priorité élevée' : 'À examiner') }}</span></summary>
        <p>{{ t(proposal.summary) }}</p>
        <ol><li v-for="step in proposal.reviewSteps" :key="step">{{ t(step) }}</li></ol>
        <small class="muted">{{ t('Validation humaine obligatoire avant toute évolution.') }}</small>
      </details>
    </div>
    <div v-if="operatorChangePreviews.length" class="operator-proposals">
      <h3>{{ t('Prévisualisations de correction') }}</h3>
      <p class="muted">{{ t('Ces dossiers structurent les preuves et les validations nécessaires. Ils ne modifient ni DNS, ni TLS, ni les routes.') }}</p>
      <details v-for="preview in operatorChangePreviews" :key="preview.id" class="operator-proposal">
        <summary><strong>{{ t(preview.title) }}</strong><span class="status-chip status-queued">{{ t('Préparation uniquement') }}</span></summary>
        <p><strong>{{ t('Preuve observée') }} :</strong> {{ preview.evidence }}</p>
        <p><strong>{{ t('Informations à confirmer') }}</strong></p>
        <ol><li v-for="item in preview.requiredInputs" :key="item">{{ t(item) }}</li></ol>
        <p><strong>{{ t('Garde-fous obligatoires') }}</strong></p>
        <ol><li v-for="gate in preview.safetyGates" :key="gate">{{ t(gate) }}</li></ol>
        <small class="muted">{{ t('Aucune exécution disponible. Toute évolution future nécessitera un plan explicite et une approbation humaine.') }}</small>
        <div class="operator-finding-actions" v-if="auth.user?.role === 'admin'">
          <span v-if="operatorChangeReviews[preview.id]" class="operator-review-status">
            <span class="status-chip" :class="'status-' + (operatorChangeReviews[preview.id].decision === 'accepted_for_planning' ? 'succeeded' : operatorChangeReviews[preview.id].decision === 'rejected' ? 'failed' : 'queued')">{{ t(operatorChangeReviews[preview.id].decision === 'accepted_for_planning' ? 'Accepté pour planification' : operatorChangeReviews[preview.id].decision === 'rejected' ? 'Rejeté' : 'Preuves nécessaires') }}</span>
            <small class="muted">{{ t('Décision enregistrée le') }} {{ formatOperatorReviewDate(operatorChangeReviews[preview.id].reviewedAt) }}</small>
          </span>
          <div class="operator-change-review-actions">
            <button class="text-button" :disabled="operatorChangeReviewSaving[preview.id]" @click="reviewOperatorChangePreview(preview, 'needs_evidence')">{{ t('Demander des preuves') }}</button>
            <button class="text-button" :disabled="operatorChangeReviewSaving[preview.id]" @click="reviewOperatorChangePreview(preview, 'accepted_for_planning')">{{ t('Accepter pour planification') }}</button>
            <button class="text-button" :disabled="operatorChangeReviewSaving[preview.id]" @click="reviewOperatorChangePreview(preview, 'rejected')">{{ t('Rejeter') }}</button>
          </div>
          <small v-if="operatorChangeReviewErrors[preview.id]" class="status-error">{{ operatorChangeReviewErrors[preview.id] }}</small>
          <div v-if="operatorChangeReviews[preview.id]?.decision === 'accepted_for_planning'" class="operator-change-plan-draft">
            <h4>{{ t('Brouillon de plan de correction') }}</h4>
            <template v-if="!operatorChangePlanDraftByPreview[preview.id] || operatorChangePlanDraftByPreview[preview.id].status === 'rejected' || operatorChangePlanDraftByPreview[preview.id].status === 'stale' || Date.parse(operatorChangePlanDraftByPreview[preview.id].expiresAt) <= Date.now()">
              <template v-if="preview.kind === 'dns-record-review'">
                <label>{{ t('Nom DNS') }}<input v-model="getOperatorChangePlanForm(preview.id).recordName" :placeholder="t('app.example.com')" /></label>
                <label>{{ t('Type DNS') }}<select v-model="getOperatorChangePlanForm(preview.id).recordType"><option value="" disabled>{{ t('Sélectionner un type') }}</option><option value="A">A</option><option value="AAAA">AAAA</option><option value="CNAME">CNAME</option></select></label>
                <label>{{ t('Cible confirmée') }}<input v-model="getOperatorChangePlanForm(preview.id).targetValue" :placeholder="t('Adresse IP ou nom DNS confirmé')" /></label>
                <label>{{ t('TTL en secondes') }}<input v-model="getOperatorChangePlanForm(preview.id).ttlSeconds" type="number" min="60" max="86400" /></label>
              </template>
              <template v-else-if="preview.kind === 'tls-san-review'">
                <label>{{ t('Nom DNS') }}<input v-model="getOperatorChangePlanForm(preview.id).hostname" :placeholder="t('app.example.com')" /></label>
                <label>{{ t('SAN attendus, séparés par des virgules') }}<input v-model="getOperatorChangePlanForm(preview.id).expectedSans" :placeholder="t('app.example.com, autre.example.com')" /></label>
                <label>{{ t('Source du certificat') }}<select v-model="getOperatorChangePlanForm(preview.id).certificateSource"><option value="" disabled>{{ t('Sélectionner une source') }}</option><option value="existing-acme">{{ t('ACME existant') }}</option><option value="new-acme">{{ t('Nouvel ACME') }}</option></select></label>
                <label>{{ t('Méthode de challenge') }}<select v-model="getOperatorChangePlanForm(preview.id).challengeMethod"><option value="" disabled>{{ t('Sélectionner une méthode') }}</option><option value="http-01">HTTP-01</option><option value="dns-01">DNS-01</option></select></label>
              </template>
              <template v-else>
                <label>{{ t('Fichier de route SWAG') }}<input v-model="getOperatorChangePlanForm(preview.id).routeFile" placeholder="app.subdomain.conf" /></label>
                <label>{{ t('Service déclaré') }}<input v-model="getOperatorChangePlanForm(preview.id).serviceId" /></label>
                <label>{{ t('Hôte upstream') }}<input v-model="getOperatorChangePlanForm(preview.id).upstreamHost" /></label>
                <label>{{ t('Port upstream') }}<input v-model="getOperatorChangePlanForm(preview.id).upstreamPort" type="number" min="1" max="65535" /></label>
              </template>
              <button class="text-button" :disabled="operatorChangePlanSaving[preview.id]" @click="createOperatorChangePlanDraft(preview)">{{ operatorChangePlanSaving[preview.id] ? t('Création…') : t('Créer un brouillon non exécutable') }}</button>
              <small v-if="operatorChangePlanErrors[preview.id]" class="status-error">{{ operatorChangePlanErrors[preview.id] }}</small>
            </template>
            <div v-else class="operator-change-plan-summary">
              <small v-if="operatorChangePlanDraftByPreview[preview.id].status === 'stale'" class="status-error">Motif : {{ operatorChangeStaleReasonLabel(operatorChangePlanDraftByPreview[preview.id].staleReason) }}<span v-if="operatorChangePlanDraftByPreview[preview.id].staleAt"> · {{ new Date(operatorChangePlanDraftByPreview[preview.id].staleAt ?? '').toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR') }}</span></small>
              <span class="status-chip" :class="operatorChangePlanDraftByPreview[preview.id].status === 'approved-for-manual-review' ? 'status-succeeded' : operatorChangePlanDraftByPreview[preview.id].status === 'rejected' ? 'status-failed' : 'status-queued'">{{ t(operatorChangePlanDraftByPreview[preview.id].status === 'approved-for-manual-review' ? 'Validé pour revue manuelle' : operatorChangePlanDraftByPreview[preview.id].status === 'rejected' ? 'Brouillon rejeté' : operatorChangePlanDraftByPreview[preview.id].status === 'stale' ? 'Dossier invalidé — nouvelle revue requise' : 'Brouillon à examiner') }}</span>
              <p><strong>{{ t('Digest') }} :</strong> <code>{{ operatorChangePlanDraftByPreview[preview.id].planDigest.slice(0, 16) }}…</code></p>
              <p><strong>{{ t('Proposition') }}</strong></p>
              <ul><li v-for="(value, key) in operatorChangePlanDraftByPreview[preview.id].proposal" :key="key"><strong>{{ key }} :</strong> {{ Array.isArray(value) ? value.join(', ') : value }}</li></ul>
              <button class="text-button" @click="copyOperatorChangePlanRunbook(operatorChangePlanDraftByPreview[preview.id])">{{ operatorChangePlanRunbookCopied[operatorChangePlanDraftByPreview[preview.id]._id] ? t('Dossier copié') : t('Copier le dossier de revue') }}</button>
              <small v-if="operatorChangePlanRunbookErrors[operatorChangePlanDraftByPreview[preview.id]._id]" class="status-error">{{ operatorChangePlanRunbookErrors[operatorChangePlanDraftByPreview[preview.id]._id] }}</small>
              <p><strong>{{ t('Préconditions') }}</strong></p><ol><li v-for="item in operatorChangePlanDraftByPreview[preview.id].preconditions" :key="item">{{ t(item) }}</li></ol>
              <p><strong>{{ t('Impacts') }}</strong></p><ol><li v-for="item in operatorChangePlanDraftByPreview[preview.id].impacts" :key="item">{{ t(item) }}</li></ol>
              <p><strong>{{ t('Retour arrière') }} :</strong> {{ t(operatorChangePlanDraftByPreview[preview.id].rollback) }}</p>
              <small class="muted">{{ t('Revue manuelle uniquement. Aucune exécution, mutation ou action agent n’est autorisée.') }}</small>
              <div v-if="operatorChangePlanDraftByPreview[preview.id].status === 'draft'" class="operator-change-review-actions">
                <button class="text-button" :disabled="operatorChangePlanDecisionSaving[operatorChangePlanDraftByPreview[preview.id]._id]" @click="decideOperatorChangePlanDraft(operatorChangePlanDraftByPreview[preview.id], 'approve-for-manual-review')">{{ t('Valider pour revue manuelle') }}</button>
                <button class="text-button" :disabled="operatorChangePlanDecisionSaving[operatorChangePlanDraftByPreview[preview.id]._id]" @click="decideOperatorChangePlanDraft(operatorChangePlanDraftByPreview[preview.id], 'reject')">{{ t('Rejeter le brouillon') }}</button>
              </div>
              <small v-if="operatorChangePlanDecisionErrors[operatorChangePlanDraftByPreview[preview.id]._id]" class="status-error">{{ operatorChangePlanDecisionErrors[operatorChangePlanDraftByPreview[preview.id]._id] }}</small>
            </div>
          </div>
        </div>
      </details>
    </div>
  </section>
  <p v-if="loading && !services.length" class="muted">{{ t("Chargement du catalogue…") }}</p>
  <section v-show="tab === 'catalog'" class="panel his-dependency-graph">
    <div class="section-heading">
      <div><p class="eyebrow">{{ t("CARTOGRAPHIE HIS") }}</p><h2>{{ t("Graphe des dépendances") }}</h2></div>
      <span class="role-label">{{ t("Lecture seule") }}</span>
    </div>
    <p class="muted">{{ t("Déplace les nœuds et zoome pour explorer les relations. Survole un lien pour lire sa justification. Les flèches des dépendances pointent vers le prérequis ; les flèches grises représentent uniquement l’ordre observé dans l’installateur.") }}</p>
    <div class="dependency-legend">
      <span><i class="legend-dot required"></i>{{ t("Obligatoire") }}</span>
      <span><i class="legend-dot conditional"></i>{{ t("Conditionnelle") }}</span>
      <span><i class="legend-dot integration"></i>{{ t("Intégration") }}</span>
      <span><i class="legend-dot deployment"></i>{{ t("Ordre observé") }}</span>
    </div>
    <VChart class="dependency-chart" :option="dependencyGraphOption" autoresize />
    <p class="muted dependency-note">{{ t("Le socle Proxmox, réseau et stockage est commun à l’infrastructure et n’est pas représenté comme une dépendance entre services. Ce graphe ne déclenche aucune action.") }}</p>
  </section>

  <HisTopologyPanel v-show="tab === 'state'" v-if="inventory" :services="inventory.services" :entries="runtime?.entries ?? []" :servers="inventory.servers" :coverage="inventory.coverage" :names="Object.fromEntries(services.map((service) => [service.id, service.name]))" />

  <section v-show="tab === 'state'" class="panel his-inventory-overview">
    <div class="section-heading">
      <div><p class="eyebrow">{{ t("RAPPROCHEMENT PROXMOX") }}</p><h2>{{ t("Présence des machines") }}</h2></div>
      <span class="role-label">{{ t(inventory ? inventoryCoverageLabels[inventory.coverage] : inventoryLoading ? 'Interrogation…' : 'Indisponible') }}</span>
    </div>
    <p v-if="inventoryError" class="notice error-notice" role="alert">{{ inventoryError }}</p>
    <p class="muted">{{ t("Comparaison des identifiants CT/VM du catalogue HIS avec les invités des serveurs Proxmox enregistrés. La présence d’une machine ne prouve pas que son service est installé, fonctionnel ou à jour.") }}</p>
    <div v-if="inventory" class="his-inventory-servers">
      <span v-for="server in inventory.servers" :key="server.id" class="inventory-server">
        {{ server.name }} · {{ t(server.status === 'online' ? 'Complet' : server.status === 'partial' ? 'Partiel' : 'Hors ligne') }} · {{ server.guestCount }} invités
      </span>
    </div>
    <p v-else-if="!inventoryLoading && !inventoryError" class="muted">{{ t("Aucun inventaire disponible.") }}</p>
  </section>
  <section v-show="tab === 'state'" class="panel his-runtime-overview">
    <div class="section-heading">
      <div><p class="eyebrow">{{ t("REGISTRE RUNTIME") }}</p><h2>{{ t("État réel des instances HIS") }}</h2></div>
      <span class="role-label">{{ runtime ? runtime.entries.length + ' ' + t('instance(s)') : runtimeLoading ? t('Actualisation…') : t('Indisponible') }}</span>
    </div>
    <p class="muted">{{ t("Les états de l’invité, du service applicatif et de la version sont indépendants. Une VM/CT en fonctionnement ne signifie pas que son application est saine.") }}</p>
    <p v-if="runtimeError" class="notice error-notice" role="alert">{{ runtimeError }}</p>
    <p v-if="runtime?.duplicateInstanceIds.length" class="notice" role="status">{{ t('Identités runtime dupliquées :') }} {{ runtime.duplicateInstanceIds.join(', ') }}. {{ t('Aucun enregistrement n’est choisi automatiquement.') }}</p>
    <div v-if="runtime" class="his-runtime-coverage">
      <strong>{{ t('Couverture de l’inventaire :') }} {{ t(runtime.coverage.status === 'complete' ? 'complète' : runtime.coverage.status === 'partial' ? 'partielle' : 'indisponible') }}</strong>
      <ul><li v-for="server in runtime.coverage.servers" :key="server.serverId">{{ server.serverName }} · {{ t(server.status === 'online' ? 'Complet' : server.status === 'partial' ? 'Partiel' : 'Hors ligne') }}<span v-if="server.expectedNodes !== undefined"> · {{ t('Nœuds interrogés') }} {{ server.queriedNodes ?? 0 }}/{{ server.expectedNodes }}</span><span v-if="server.observedAt"> · {{ t('Observé') }} {{ new Date(server.observedAt).toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR') }}</span><span v-if="server.reason"> · {{ server.reason }}</span></li></ul>
    </div>
    <div v-if="runtime?.embeddedComponents.length" class="his-embedded-discovery">
      <h3>{{ t("Découverte des composants intégrés") }}</h3>
      <article v-for="component in runtime.embeddedComponents" :key="component.serviceId + ':' + component.serverId">
        <strong>{{ component.name }}</strong><span>{{ component.serverName }} · {{ component.guestType?.toUpperCase() ?? t('Invité') }} {{ component.guestId }}</span>
        <span>{{ t(component.state === 'observed' ? 'Composant explicitement observé' : component.state === 'host-present-unverified' ? 'Hôte présent, composant non vérifié' : component.state === 'host-absent' ? 'Hôte absent' : component.state === 'ambiguous' ? 'Identité ambiguë' : component.state === 'orphaned' ? 'Entrée sans parent valide' : 'État inconnu') }}</span><small class="muted">{{ component.explanation }}</small>
      </article>
    </div>
    <div v-if="runtime?.entries.length" class="his-runtime-grid">
      <article v-for="entry in runtime.entries" :key="entry.instanceId + entry.guest.serverId" class="his-runtime-card">
        <div class="his-runtime-heading"><strong>{{ serviceName(entry.serviceId) }}</strong><small>{{ entry.instanceId }}</small></div>
        <div class="his-runtime-dimensions">
          <div><span>{{ t('Invité') }} {{ entry.guest.type.toUpperCase() }} {{ entry.guest.id }}</span><strong :class="'runtime-' + entry.state.guest.freshness">{{ t(runtimeStateLabels[entry.state.guest.state]) }} · {{ t(freshnessLabels[entry.state.guest.freshness]) }}</strong></div>
          <div><span>{{ t("Service") }}</span><strong :class="'runtime-' + entry.state.service.freshness">{{ t(runtimeStateLabels[entry.state.service.state]) }} · {{ t(freshnessLabels[entry.state.service.freshness]) }}</strong></div>
          <div><span>{{ t("Version") }}</span><strong :class="'runtime-' + entry.state.version.freshness">{{ entry.state.version.value || t('Inconnue') }} · {{ t(freshnessLabels[entry.state.version.freshness]) }}{{ entry.state.version.source ? ' · ' + entry.state.version.source : '' }}</strong></div>
        </div>
        <small class="muted">{{ t('Serveur') }} {{ entry.guest.serverId }} · {{ t(entry.relation === 'embedded' ? 'Composant intégré' : 'Instance autonome') }} · {{ t('Source') }} {{ entry.source }} · {{ t('Vu') }} {{ new Date(entry.lastSeenAt).toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR') }}</small>
      </article>
    </div>
    <p v-else-if="runtime && !runtimeLoading" class="muted">{{ t("Aucune instance runtime déclarée par HIS.") }}</p>
  </section>
  <section v-show="tab === 'catalog'" class="resource-inventory">
    <div class="section-heading">
      <div><p class="eyebrow">{{ t("INVENTAIRE LOGICIEL") }}</p><h2>{{ t("Services HIS") }}</h2></div>
      <small class="muted">{{ services.length }} entrées</small>
    </div>
    <div class="his-catalog-toolbar" role="search" aria-label="Recherche dans le catalogue HIS">
      <label>{{ t('Rechercher un service') }}<input v-model="catalogSearch" type="search" :placeholder="t('Nom, fonction ou mot-clé…')"></label>
      <label>{{ t('Catégorie') }}<select v-model="catalogCategory"><option value="all">{{ t('Toutes les catégories') }}</option><option v-for="(label, key) in categoryLabels" :key="key" :value="key">{{ t(label) }}</option></select></label>
      <label>{{ t('Santé du service') }}<select v-model="catalogHealth"><option value="all">{{ t('Tous les états') }}</option><option v-for="(label, key) in catalogHealthLabels" :key="key" :value="key">{{ t(label) }}</option></select></label>
      <span class="muted">{{ filteredServices.length }} / {{ services.length }} {{ t('services') }}</span>
    </div>
    <div v-if="filteredServices.length" class="his-service-grid">
      <article v-for="service in filteredServices" :key="service.id" class="panel his-service-card">
        <div class="his-service-heading">
          <div class="his-service-title">
            <label class="his-select-label">
              <input v-model="selectedServices" type="checkbox" :value="service.id" :aria-label="'Sélectionner ' + service.name">
              <span><h3>{{ service.name }}</h3><small class="muted">{{ service.id }}</small></span>
            </label>
          </div>
          <span class="role-label">{{ t(riskLabels[service.risk]) }}</span>
        </div>
        <p>{{ service.description }}</p>
        <div class="his-service-tags"><span class="his-category-chip">{{ t(categoryLabels[service.category]) }}</span><span v-for="tag in service.tags" :key="tag" class="his-tag">{{ tag }}</span></div>
        <div class="his-service-meta">
          <span>{{ t(kindLabels[service.kind]) }}</span>
          <span>{{ guestLabel(service) }}</span>
          <span v-if="service.configKey">{{ t("Variable :") }}<code>{{ service.configKey }}</code></span>
          <span v-else-if="service.configSource === 'runtime-registry'">{{ t("Configuration : registre dynamique des applications") }}</span>
          <span>{{ t('Défaut HIS :') }} {{ t(modeLabels[String(service.defaultMode)] ?? String(service.defaultMode)) }}</span>
          <span>{{ t('Ressources :') }} {{ t(service.resourceDemand === 'low' ? 'Faibles' : service.resourceDemand === 'moderate' ? 'Modérées' : service.resourceDemand === 'high' ? 'Élevées' : 'Variables') }}</span>
          <span>{{ t('Exposition :') }} {{ t(service.networkExposure === 'public' ? 'Publique' : service.networkExposure === 'vpn' ? 'VPN' : service.networkExposure === 'internal' ? 'Interne' : service.networkExposure === 'embedded' ? 'Intégrée' : 'Variable') }}</span>
          <span v-if="service.prerequisites.length">{{ t('Prérequis :') }} {{ service.prerequisites.map(serviceName).join(', ') }}</span>
        </div>
        <details class="his-service-details"><summary>{{ t('Accès, sauvegarde et points de vigilance') }}</summary>
          <div><strong>{{ t('Données et ressources accessibles') }}</strong><ul><li v-for="item in service.dataAccess" :key="item">{{ t(item) }}</li></ul></div>
          <div><strong>{{ t('Configuration d’accès déclarée dans HIS') }}</strong><ul v-if="service.accessConfigKeys.length"><li v-for="key in service.accessConfigKeys" :key="key"><code>{{ key }}</code></li></ul><p v-else class="muted">{{ t('Aucune variable de publication web dédiée.') }}</p><ul><li v-for="item in service.accessNotes" :key="item">{{ t(item) }}</li></ul><p class="muted">{{ t('Ce sont des clés de configuration, pas les domaines ou routes réellement actifs.') }}</p></div>
          <div><strong>{{ t('Périmètre de sauvegarde à couvrir') }}</strong><p>{{ t(backupTargetLabels[service.backupTarget]) }}</p><ul><li v-for="item in service.backupScope" :key="item">{{ t(item) }}</li></ul><p class="muted">{{ t('Ce périmètre est une recommandation descriptive, pas une preuve de sauvegarde existante ou vérifiée.') }}</p></div>
          <div><strong>{{ t('Précautions de restauration') }}</strong><ul><li v-for="item in service.restoreNotes" :key="item">{{ t(item) }}</li></ul></div>
          <div v-if="auth.user?.role === 'admin' && backupPolicies[service.id]" class="his-backup-policy">
            <strong>{{ t('Politique de sauvegarde attendue') }}</strong>
            <label><input v-model="backupPolicies[service.id].enabled" type="checkbox" /> {{ t('Activer les alertes de politique') }}</label>
            <label>{{ t('Âge maximal') }} <input v-model.number="backupPolicies[service.id].maxAgeDays" type="number" min="1" max="365" /></label>
            <label>{{ t('Nombre minimal d’archives') }} <input v-model.number="backupPolicies[service.id].minimumArchives" type="number" min="1" max="100" /></label>
            <p class="muted">{{ t('Valeurs initiales indicatives : 7 jours et 2 archives. Cette politique compare uniquement les métadonnées Proxmox visibles.') }}</p>
            <p v-if="backupPolicyLoadError" class="status-error" role="alert">{{ backupPolicyLoadError }}</p>
            <p v-if="backupPolicyErrors[service.id]" class="status-error" role="alert">{{ backupPolicyErrors[service.id] }}</p>
            <button class="text-button" :disabled="backupPolicySaving[service.id]" @click="saveBackupPolicy(service.id)">{{ backupPolicySaving[service.id] ? t('Enregistrement…') : t('Enregistrer la politique') }}</button>
          </div>
          <div class="his-backup-coverage">
            <strong>{{ t('Archives Proxmox présentes sur les invités cibles') }}</strong>
            <p class="muted">{{ t('Cette consultation liste les archives de l’invité hébergeur ; elle ne vérifie pas le contenu applicatif ni la cohérence des bases.') }}</p>
            <button class="text-button" :disabled="backupCoverageLoading[service.id] || inventoryLoading || runtimeLoading" @click="loadServiceBackupCoverage(service)">
              {{ backupCoverageLoading[service.id] ? t('Consultation…') : backupCoverageResults[service.id] ? t('Actualiser les archives') : t('Consulter les archives') }}
            </button>
            <p v-if="backupCoverageErrors[service.id]" class="status-error" role="status">{{ backupCoverageErrors[service.id] }}</p>
            <div v-for="target in backupCoverageResults[service.id] ?? []" :key="target.key" class="his-backup-target">
              <strong>{{ target.label }}</strong>
              <p v-if="!target.error && target.backups.length" class="muted">{{ backupTargetSummary(target) }}</p>
              <p v-if="target.error" class="status-error">{{ target.error }}</p>
              <p v-else-if="!target.backups.length" class="muted">{{ t('Aucune archive retournée pour cet invité.') }}</p>
              <ul v-else><li v-for="archive in target.backups" :key="archive.volid">
                <div class="his-backup-archive-row">
                  <span>{{ archive.volid }} · {{ archive.ctime ? new Date(archive.ctime * 1000).toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR') : t('Date inconnue') }}<span v-if="archive.size"> · {{ (archive.size / 1073741824).toFixed(2) }} GiB</span></span>
                  <button class="text-button" @click="previewServiceBackupRestore(service, target, archive)">{{ t('Prévisualiser la restauration') }}</button>
                </div>
                <div v-if="backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')]" class="his-restore-preview">
                  <strong>{{ t('Prévisualisation non exécutable') }}</strong>
                  <p><strong>{{ t('Synthèse des preuves') }} :</strong> {{ backupAssessmentStatusLabel(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].evidenceAssessment.status) }}</p>
                  <ul v-if="backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].evidenceAssessment.reasons.length"><li v-for="reason in backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].evidenceAssessment.reasons" :key="reason">{{ t(reason) }}</li></ul>
                  <button class="text-button" @click="copyBackupRestoreRunbook(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')])">{{ backupRestoreRunbookCopied[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')] ? t('Dossier copié') : t('Copier le dossier de revue') }}</button>
                  <p v-if="backupRestoreRunbookErrors[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')]" class="status-error" role="status">{{ backupRestoreRunbookErrors[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')] }}</p>
                  <p>{{ t('Source exacte') }} : {{ target.serverId }} · {{ target.node }} · {{ target.type.toUpperCase() }} {{ target.vmid }}</p>
                  <p>{{ t('Archive') }} : {{ archive.volid }}</p>
                  <p><strong>{{ t('Complétude des métadonnées') }} :</strong> {{ backupAssessmentStatusLabel(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].metadataAssessment.status) }}</p>
                  <ul><li v-for="check in backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].metadataAssessment.checks" :key="check.field">{{ check.field }} : {{ backupAssessmentStatusLabel(check.status) }} — {{ t(check.detail) }}</li></ul>
                  <p><strong>{{ t('Correspondance identité source') }} :</strong> {{ backupAssessmentStatusLabel(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].sourceIdentityAssessment.status) }}</p>
                  <p><strong>{{ t('Politique de rétention') }} :</strong> {{ backupAssessmentStatusLabel(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].policyAssessment.status) }}</p>
                  <ul><li v-for="check in backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].policyAssessment.checks" :key="check.field">{{ check.field }} : {{ backupAssessmentStatusLabel(check.status) }} — {{ t(check.detail) }}</li></ul>
                  <p><strong>{{ t('Profondeur de sauvegarde') }} :</strong> {{ backupAssessmentStatusLabel(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].depthAssessment.status) }} · {{ t(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].depthAssessment.detail) }}</p>
                  <p><strong>{{ t('Fraîcheur selon la rétention') }} :</strong> {{ backupAssessmentStatusLabel(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].freshnessAssessment.status) }} · {{ t(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].freshnessAssessment.detail) }}</p>
                  <p><strong>{{ t('Compatibilité du format') }} :</strong> {{ backupAssessmentStatusLabel(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].formatAssessment.status) }} · {{ t(backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].formatAssessment.detail) }}</p>
                  <ul><li v-for="check in backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].sourceIdentityAssessment.checks" :key="check.field">{{ check.field }} : {{ backupAssessmentStatusLabel(check.status) }} — {{ t(check.detail) }}</li></ul>
                  <p>{{ t('Périmètre applicatif déclaré') }}</p>
                  <ul><li v-for="item in service.backupScope" :key="item">{{ t(item) }}</li></ul>
                  <p>{{ t('Précautions') }}</p>
                  <ul><li v-for="item in service.restoreNotes" :key="item">{{ t(item) }}</li></ul>
                  <p>{{ t('Contrôles préalables') }}</p>
                  <ul><li v-for="item in backupRestorePreviews[[service.id, target.serverId, target.node, target.type, target.vmid, archive.volid].join(':')].checks" :key="item">{{ t(item) }}</li></ul>
                  <p class="muted">{{ t('Cette prévisualisation ne vérifie pas l’intégrité de l’archive et ne déclenche aucune restauration.') }}</p>
                </div>
              </li></ul>
            </div>
          </div>
          <div><strong>{{ t('À vérifier avant intervention') }}</strong><ul><li v-for="item in service.reviewNotes" :key="item">{{ t(item) }}</li></ul></div>
        </details>
        <div v-if="serviceRuntimeEntries(service.id).length" class="his-service-runtime">
          <strong>{{ t('Santé applicative') }} · {{ t(catalogHealthLabels[serviceHealth(service.id)]) }}</strong>
          <div v-for="entry in serviceRuntimeEntries(service.id)" :key="entry.instanceId + entry.guest.serverId">
            <span>{{ entry.instanceId }} · {{ entry.guest.type.toUpperCase() }} {{ entry.guest.id }}</span>
            <span :class="'runtime-' + entry.state.service.freshness">{{ t(runtimeStateLabels[entry.state.service.state]) }} · {{ t(freshnessLabels[entry.state.service.freshness]) }}</span>
            <small>{{ t('Version') }} : {{ entry.state.version.value || t('Inconnue') }} · {{ t(freshnessLabels[entry.state.version.freshness]) }}</small>
          </div>
        </div>
        <div v-else class="his-service-runtime muted">{{ t('Aucune preuve runtime fraîche disponible.') }}</div>
        <div v-if="serviceInventory(service.id)" class="his-inventory-panel">
          <div class="his-inventory-result">
            <strong :class="'inventory-state-' + serviceInventory(service.id)!.state">{{ t(inventoryStateLabels[serviceInventory(service.id)!.state]) }}</strong>
            <small v-for="match in serviceInventory(service.id)!.matches" :key="match.serverId + match.node + match.type + match.vmid">
              {{ match.serverName }} · {{ match.node }} · {{ match.type === 'vm' ? 'VM' : 'CT' }} {{ match.vmid }} · {{ t(proxmoxGuestState(match.status)) }}
            </small>
          </div>
          <p class="muted inventory-explanation">{{ serviceInventory(service.id)!.explanation }}</p>
        </div>
        <p v-else-if="inventoryLoading" class="muted">{{ t("Inventaire Proxmox en cours…") }}</p>
        <div v-if="canQueryStatus(service)" class="his-status-panel">
          <div class="his-status-actions">
            <button class="text-button" :disabled="statusLoading[service.id]" @click="queryStatus(service)">
              {{ statusLoading[service.id] ? t('Interrogation…') : t('Interroger le statut') }}
            </button>
            <span v-if="statusJobs[service.id]" class="status-chip" :class="'status-' + statusJobs[service.id].status">
              {{ t(jobStateLabels[statusJobs[service.id].status]) }}
            </span>
          </div>
          <p v-if="statusErrors[service.id]" class="status-error" role="alert">{{ statusErrors[service.id] }}</p>
          <template v-if="statusJobs[service.id]?.status === 'succeeded' && statusJobs[service.id]?.result">
            <div class="his-status-result">
              <strong :class="'state-' + statusJobs[service.id].result!.result.state">
                {{ t(stateLabels[statusJobs[service.id].result!.result.state]) }}
              </strong>
              <small>Invité {{ statusJobs[service.id].result!.result.guestId }} · {{ new Date(statusJobs[service.id].result!.result.observedAt).toLocaleTimeString(locale === 'en' ? 'en-US' : 'fr-FR') }}</small>
            </div>
            <ul v-if="statusJobs[service.id].result!.result.components.length" class="his-component-list">
              <li v-for="component in statusJobs[service.id].result!.result.components" :key="component.name">
                <span>{{ component.name }}</span><strong :class="'state-' + component.state">{{ t(stateLabels[component.state]) }}</strong>
              </li>
            </ul>
            <section v-if="service.id === 'swag' && statusJobs[service.id].result!.result.routeInventory" class="his-route-inventory">
              <div class="his-route-heading">
                <strong>{{ t('Domaines et routes détectés') }}</strong>
                <span class="status-chip" :class="'status-' + statusJobs[service.id].result!.result.routeInventory!.status">{{ t(statusJobs[service.id].result!.result.routeInventory!.status === 'complete' ? 'Inventaire complet' : statusJobs[service.id].result!.result.routeInventory!.status === 'partial' ? 'Inventaire partiel' : 'Inventaire indisponible') }}</span>
              </div>
              <p v-if="statusJobs[service.id].result!.result.routeInventory!.error" class="muted">{{ t('Détail') }} : {{ statusJobs[service.id].result!.result.routeInventory!.error }}</p>
              <ul v-if="statusJobs[service.id].result!.result.routeInventory!.routes?.length" class="his-route-domain-list">
                <li v-for="route in statusJobs[service.id].result!.result.routeInventory!.routes" :key="route.domain">
                  <code>{{ route.domain }}</code><button class="text-button" @click="copyRouteDiagnostic(route, statusJobs[service.id].result!.result.routeInventory!, statusJobs[service.id]!, 'markdown')">{{ routeDiagnosticCopied[statusJobs[service.id].jobId + ':' + route.domain + ':markdown'] ? t('Diagnostic copié') : t('Copier Markdown') }}</button><button class="text-button" @click="copyRouteDiagnostic(route, statusJobs[service.id].result!.result.routeInventory!, statusJobs[service.id]!, 'json')">{{ routeDiagnosticCopied[statusJobs[service.id].jobId + ':' + route.domain + ':json'] ? t('JSON copié') : t('Copier JSON') }}</button><span v-if="routeDiagnosticErrors[statusJobs[service.id].jobId + ':' + route.domain + ':markdown'] || routeDiagnosticErrors[statusJobs[service.id].jobId + ':' + route.domain + ':json']" class="status-error">{{ t('Impossible de copier le dossier de diagnostic.') }}</span><span class="muted">{{ t(route.serviceId ?? 'Non attribué') }}</span><span class="muted">{{ routeGuestMappingSummary(route.serviceId) }}</span><span class="status-chip" :class="'status-' + (route.certificateCoverage === 'covered' ? 'succeeded' : route.certificateCoverage === 'unknown' ? 'queued' : 'failed')">{{ t(route.certificateCoverage === 'covered' ? 'Certificat couvrant' : route.certificateCoverage === 'not_covered' ? 'Certificat non couvrant' : 'Couverture à vérifier') }}</span><small class="muted">{{ routeCertificateMappingSummary(route, statusJobs[service.id].result!.result.routeInventory!) }}</small><small v-if="routeConsistencySummary(route, statusJobs[service.id].result!.result.routeInventory!)" class="muted">{{ t('Points de vigilance') }} : {{ routeConsistencySummary(route, statusJobs[service.id].result!.result.routeInventory!) }}</small><span class="status-chip" :class="'status-' + (route.dnsStatus === 'resolved' ? 'succeeded' : route.dnsStatus === 'unresolved' ? 'failed' : 'queued')">{{ t(route.dnsStatus === 'resolved' ? 'DNS résolu' : route.dnsStatus === 'unresolved' ? 'DNS non résolu' : 'DNS inconnu') }}</span>
                </li>
              </ul>
              <ul v-else-if="statusJobs[service.id].result!.result.routeInventory!.domains.length" class="his-route-domain-list">
                <li v-for="domain in statusJobs[service.id].result!.result.routeInventory!.domains" :key="domain"><code>{{ domain }}</code></li>
              </ul>
              <p v-else class="muted">{{ t('Aucun domaine détecté dans la configuration Nginx.') }}</p>
              <p class="muted">{{ t('La résolution DNS est vérifiée depuis le résolveur de l’hôte Proxmox, pas depuis les clients.') }}</p>
              <strong>{{ t('Certificats TLS') }}</strong>
              <ul v-if="statusJobs[service.id].result!.result.routeInventory!.certificates.length" class="his-route-cert-list">
                <li v-for="certificate in statusJobs[service.id].result!.result.routeInventory!.certificates" :key="certificate.name">
                  <span>{{ certificate.name }}</span>
                  <span class="status-chip" :class="'status-' + (certificate.state === 'valid' ? 'succeeded' : certificate.state === 'unknown' ? 'queued' : 'failed')">{{ t(certificate.state === 'valid' ? 'Valide' : certificate.state === 'expiring_soon' ? 'Expire bientôt' : certificate.state === 'expired' ? 'Expiré' : 'Inconnu') }}</span>
                  <small v-if="certificate.expiresAt">{{ t('Expiration') }} : {{ new Date(certificate.expiresAt).toLocaleDateString(locale === 'en' ? 'en-US' : 'fr-FR') }}</small>
                  <small v-if="certificate.domains?.length">{{ t('Noms DNS du certificat') }} : {{ certificate.domains.join(', ') }}</small>
                </li>
              </ul>
              <p v-else class="muted">{{ t('Aucun certificat Let’s Encrypt correspondant détecté.') }}</p>
              <div v-if="statusJobs[service.id].result!.result.routeInventory!.unreferencedCertificatesStatus">
                <div class="his-route-heading">
                  <strong>{{ t('Certificats Let’s Encrypt non référencés par les routes') }}</strong>
                  <span class="status-chip" :class="'status-' + statusJobs[service.id].result!.result.routeInventory!.unreferencedCertificatesStatus">{{ t(statusJobs[service.id].result!.result.routeInventory!.unreferencedCertificatesStatus === 'complete' ? 'Inventaire complet' : statusJobs[service.id].result!.result.routeInventory!.unreferencedCertificatesStatus === 'partial' ? 'Inventaire partiel' : 'Inventaire indisponible') }}</span>
                </div>
                <ul v-if="statusJobs[service.id].result!.result.routeInventory!.unreferencedCertificates?.length" class="his-route-cert-list">
                  <li v-for="certificate in statusJobs[service.id].result!.result.routeInventory!.unreferencedCertificates" :key="certificate.name">
                    <span>{{ certificate.name }}</span>
                    <span class="status-chip" :class="'status-' + (certificate.state === 'valid' ? 'succeeded' : certificate.state === 'unknown' ? 'queued' : 'failed')">{{ t(certificate.state === 'valid' ? 'Valide' : certificate.state === 'expiring_soon' ? 'Expire bientôt' : certificate.state === 'expired' ? 'Expiré' : 'Inconnu') }}</span>
                    <small v-if="certificate.expiresAt">{{ t('Expiration') }} : {{ new Date(certificate.expiresAt).toLocaleDateString(locale === 'en' ? 'en-US' : 'fr-FR') }}</small>
                    <small v-if="certificate.domains?.length">{{ t('Noms DNS du certificat') }} : {{ certificate.domains.join(', ') }}</small>
                  </li>
                </ul>
                <p v-else class="muted">{{ t('Aucun certificat Let’s Encrypt non référencé détecté.') }}</p>
              </div>
              <p class="muted">{{ t('Inventaire lu depuis nginx -T ; aucune configuration ni aucun certificat ne sont modifiés.') }}</p>
            </section>
          </template>
          <p v-else-if="statusJobs[service.id]?.status === 'failed'" class="status-error">La sonde a échoué : {{ statusJobs[service.id].error || 'erreur inconnue' }}</p>
        </div>
        <div v-if="service.id !== 'swag' && routesForService(service.id).length" class="his-service-routes">
          <strong>{{ t('Routes publiées via SWAG') }}</strong>
          <ul><li v-for="route in routesForService(service.id)" :key="route.domain"><code>{{ route.domain }}</code></li></ul>
        </div>
        <div v-if="!canQueryStatus(service)" class="his-service-footer">
          <span class="muted">{{ service.configurable ? 'Paramétrable dans HIS' : 'Configuration fixe' }}</span>
          <strong>{{ t(!statusReady ? 'Statut non disponible' : statusServiceIds.has(service.id) ? 'Sonde non annoncée par l’agent' : 'Sonde non exposée') }}</strong>
        </div>
      </article>
    </div>
    <p v-else class="muted">{{ t('Aucun service ne correspond à cette recherche.') }}</p>
  </section>
  <section v-show="tab === 'operations'" class="panel his-simulation">
    <div class="section-heading">
      <div><p class="eyebrow">PLANIFICATION SANS EXÉCUTION</p><h2>Simuler une sélection</h2></div>
      <span class="role-label">Simulation uniquement</span>
    </div>
    <p class="muted">Sélectionne les services dans le catalogue, puis calcule leur ordre de déploiement et les dépendances ajoutées automatiquement.</p>
    <div class="his-options">
      <label>Authentification Maps
        <select v-model="mapsAuth">
          <option value="none">Aucune</option><option value="basic">Basic Auth</option><option value="authelia">Authelia</option><option value="auto">Automatique</option>
        </select>
      </label>
      <label class="his-option-check"><input v-model="authEnabled" type="checkbox"> Authelia activé</label>
      <label class="his-option-check"><input v-model="dnsEnabled" type="checkbox"> DNS activé</label>
      <label class="his-option-check"><input v-model="dnsForWireguard" type="checkbox"> DNS utilisé par WireGuard</label>
    </div>
    <div class="his-simulation-actions">
      <span class="muted">{{ selectedServices.length }} service(s) sélectionné(s)</span>
      <button class="primary-button" :disabled="!selectedServices.length || simulationLoading" @click="runSimulation">
        {{ simulationLoading ? 'Calcul du plan…' : 'Calculer le plan' }}
      </button>
    </div>
    <p v-if="simulationError" class="notice error-notice" role="alert">{{ simulationError }}</p>
    <div v-if="simulation" class="his-simulation-result" aria-live="polite">
      <div class="simulation-banner"><strong>Plan calculé — aucune action exécutée</strong><span>executionAvailable = false</span></div>
      <div class="simulation-columns">
        <div><h3>Ordre de déploiement</h3><ol class="deployment-list"><li v-for="(id, index) in simulation.deploymentOrder" :key="id"><span class="step-number">{{ index + 1 }}</span><span>{{ serviceName(id) }}</span><small>{{ id }}</small></li></ol></div>
        <div><h3>Dépendances ajoutées</h3>
          <ul v-if="simulation.automaticallyAdded.length" class="detail-list"><li v-for="item in simulation.automaticallyAdded" :key="item.id"><strong>{{ item.name }}</strong><small>{{ item.id }} · prérequis obligatoire</small></li></ul>
          <p v-else class="muted">Aucune dépendance supplémentaire.</p>
        </div>
      </div>
      <div v-if="simulation.integrations.length" class="simulation-subsection"><h3>Intégrations détectées (facultatives)</h3><ul class="detail-list"><li v-for="item in simulation.integrations" :key="item.service + item.requires"><strong>{{ serviceName(item.service) }} ↔ {{ serviceName(item.requires) }}</strong><small>{{ item.explanation }}</small></li></ul></div>
      <div v-if="simulation.embeddedServices.length" class="simulation-subsection"><h3>Composants intégrés</h3><p>{{ simulation.embeddedServices.map(item => item.name + ' (invité ' + item.guestId + ')').join(' · ') }}</p></div>
      <div v-if="simulation.reviewRequired.length" class="simulation-subsection review-required"><h3>Revue humaine requise</h3><ul class="detail-list"><li v-for="item in simulation.reviewRequired" :key="item.id"><strong>{{ item.name }}</strong><small>{{ item.id }} · risque {{ item.risk }}</small></li></ul></div>
    </div>
  </section>

  <section v-show="tab === 'operations'" class="panel his-lifecycle-planner">
    <div class="section-heading">
      <div><p class="eyebrow">V0.4 · CYCLE DE VIE CONTRÔLÉ</p><h2>Préparer une opération HIS</h2></div>
      <span class="role-label">Exécution verrouillée</span>
    </div>
    <p class="muted">La création du plan calcule ses préconditions et attend une approbation administrateur liée à son empreinte ; elle ne contacte pas l’agent. Après approbation, seul le préflight SWAG séparé peut lancer une sonde de statut en lecture seule, si ses drapeaux sont activés.</p>
    <div class="his-options">
      <label>Service
        <select v-model="lifecycleServiceId" @change="onLifecycleServiceChange">
          <option v-for="service in services" :key="service.id" :value="service.id">{{ service.name }}</option>
        </select>
      </label>
      <label>Opération
        <select v-model="lifecycleOperation" @change="resetLifecyclePlan">
          <option v-for="operation in lifecycleOperations" :key="operation" :value="operation">{{ operation === 'install' ? 'Installer' : operation === 'reconfigure' ? 'Reconfigurer' : 'Supprimer' }}</option>
        </select>
      </label>
      <label v-if="lifecycleOperation === 'install'">Serveur Proxmox
        <select v-model="lifecycleServerId" @change="resetLifecyclePlan">
          <option value="">Choisir un serveur</option>
          <option v-for="server in inventory?.servers ?? []" :key="server.id" :value="server.id">{{ server.name }}</option>
        </select>
      </label>
      <label v-else>Instance runtime cible
        <select v-model="lifecycleRuntimeIdentity" @change="resetLifecyclePlan">
          <option value="">Choisir une instance</option>
          <option v-for="entry in lifecycleRuntimeTargets" :key="entry.guest.serverId + '|' + entry.instanceId" :value="entry.guest.serverId + '|' + entry.instanceId">{{ entry.instanceId }} · {{ entry.guest.type.toUpperCase() }} {{ entry.guest.id }} · {{ entry.guest.serverId }}</option>
        </select>
      </label>
    </div>
    <div class="his-simulation-actions">
      <span class="muted">Aucune commande libre ; paramètres stricts et fermés.</span>
      <button class="primary-button" :disabled="lifecycleLoading || !services.length || !lifecycleOperations.length" @click="createLifecyclePlan">{{ lifecycleLoading ? 'Calcul…' : 'Construire le plan' }}</button>
    </div>
    <p v-if="lifecycleError" class="notice error-notice" role="alert">{{ lifecycleError }}</p>
    <div v-if="lifecyclePlan" class="his-simulation-result">
      <div class="simulation-banner"><strong>{{ lifecyclePlan.plan.status === 'reviewable' ? 'Plan prêt pour revue humaine' : 'Plan bloqué par des préconditions' }}</strong><span>{{ lifecyclePlan.status }} · {{ lifecyclePlan.plan.risk }}</span></div>
      <p class="muted">Empreinte SHA-256 : <code>{{ lifecyclePlan.planDigest }}</code></p>
      <p class="muted">{{ t('Expiration :') }} {{ new Date(lifecyclePlan.expiresAt).toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR') }} · {{ t('Exécution : désactivée') }}</p>
      <h3>Préconditions</h3>
      <ul class="detail-list">
        <li v-for="item in lifecyclePlan.plan.preconditions" :key="item.code"><strong>{{ item.code }} · {{ lifecycleStateLabels[item.state] }}</strong><small>{{ item.detail }}</small></li>
      </ul>
      <h3>Étapes prévues</h3>
      <ol class="deployment-list"><li v-for="step in lifecyclePlan.plan.steps" :key="step.index"><span class="step-number">{{ step.index }}</span><span>{{ serviceName(step.serviceId) }} · {{ step.operation }}</span><small>{{ step.target.guestType.toUpperCase() }} {{ step.target.guestId }} · {{ step.reason }}</small></li></ol>
      <div v-if="lifecyclePlan.plan.impacts.length" class="simulation-subsection"><h3>Impacts possibles</h3><ul class="detail-list"><li v-for="impact in lifecyclePlan.plan.impacts" :key="impact">{{ impact }}</li></ul></div>
      <div v-if="lifecyclePlan.status === 'pending-approval' && auth.user?.role === 'admin'" class="his-approval-panel">
        <label class="his-option-check"><input v-model="lifecycleAcknowledged" type="checkbox"> J’ai lu les préconditions, les risques et les impacts de ce plan.</label>
        <template v-if="lifecyclePlan.plan.operation === 'remove'">
          <label class="his-option-check"><input v-model="lifecycleBackupReviewed" type="checkbox"> Je confirme avoir vérifié hors bande une sauvegarde exploitable.</label>
          <label>Seconde confirmation : saisir <code>REMOVE {{ lifecyclePlan.plan.serviceId }}</code>
            <input v-model="lifecycleSecondConfirmation" type="text" autocomplete="off">
          </label>
        </template>
        <div class="his-simulation-actions">
          <button class="primary-button" :disabled="!lifecycleCanApprove || lifecycleLoading" @click="approveLifecyclePlan">Approuver le plan</button>
          <button class="text-button" :disabled="lifecycleLoading" @click="closeLifecyclePlan('reject')">Rejeter</button>
        </div>
      </div>
      <div v-else-if="lifecyclePlan.status === 'approved'" class="notice">Plan approuvé et cible verrouillée. L’exécution reste bloquée jusqu’à la validation préproduction et à un GO distinct.</div>
      <div v-else-if="['pending-approval', 'approved'].includes(lifecyclePlan.status)" class="his-simulation-actions">
        <span class="muted">Approbation administrateur requise.</span>
        <button class="text-button" :disabled="lifecycleLoading" @click="closeLifecyclePlan('cancel')">Annuler le plan</button>
      </div>
      <p v-else class="muted">État du plan : {{ lifecyclePlan.status }}</p>
      <section v-if="lifecyclePlan.status === 'approved' && lifecyclePlan.plan.serviceId === 'swag' && lifecyclePlan.plan.operation === 'reconfigure' && auth.user?.role === 'admin'" class="simulation-subsection" aria-labelledby="his-preflight-title">
        <h3 id="his-preflight-title">Préflight SWAG en lecture seule</h3>
        <p class="muted">Vérifie la cible locale et l’état SWAG via l’agent mTLS. Cette sonde ne lance aucune reconfiguration et ne modifie aucun invité.</p>
        <button class="primary-button" :disabled="preflightLoading" @click="startLifecyclePreflight">{{ preflightLoading ? 'Préflight en cours…' : 'Lancer le préflight SWAG' }}</button>
        <p v-if="preflightError" class="notice error-notice" role="alert">{{ preflightError }}</p>
        <div v-if="lifecyclePreflight" class="notice" aria-live="polite">
          <strong>État :</strong> {{ lifecyclePreflight.status }}
          <span v-if="lifecyclePreflight.receipt"> · effet : {{ lifecyclePreflight.receipt.effectState }} · {{ lifecyclePreflight.receipt.receiptCode }}</span>
          <span v-if="lifecyclePreflight.error"> · {{ lifecyclePreflight.error }}</span>
          <p class="muted">ID opération : <code>{{ lifecyclePreflight.operationId }}</code> · aucune mutation déclenchée.</p>
        </div>
      </section>
      <section class="simulation-subsection" aria-labelledby="his-reconciliation-title">
        <h3 id="his-reconciliation-title">Réconciliation humaine</h3>
        <p class="muted">Un reçu de postcondition strict, lié au digest et à la cible exacte, est requis. Une décision ne déclenche jamais de commande distante ni de reprise automatique.</p>
        <p v-if="reconciliationLoading" class="muted">Chargement de l’historique…</p>
        <p v-if="reconciliationError" class="notice error-notice" role="alert">{{ reconciliationError }}</p>
        <ul v-if="reconciliationRecords.length" class="detail-list">
          <li v-for="record in reconciliationRecords" :key="record._id">
            <strong>{{ record.decision }} · {{ record.receipt.effectState }}</strong>
            <small>{{ new Date(record.decidedAt).toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR') }} · {{ record.auditDetail }}</small>
            <small v-for="check in record.receipt.checks" :key="check.code">{{ check.code }} : {{ check.passed ? 'validé' : 'échec' }} — {{ check.detail }}</small>
          </li>
        </ul>
        <p v-else-if="!reconciliationLoading" class="muted">Aucune décision enregistrée pour ce plan.</p>
        <div v-if="auth.user?.role === 'admin'" class="his-approval-panel">
          <label>Décision humaine
            <select v-model="reconciliationDecision">
              <option value="confirm-no-effect">Confirmer l’absence d’effet</option>
              <option value="confirm-completed">Confirmer les postconditions terminées</option>
              <option value="keep-ambiguous">Conserver l’état ambigu et le verrou</option>
            </select>
          </label>
          <label>Reçu JSON de postcondition
            <textarea v-model="reconciliationReceiptText" rows="7" spellcheck="false" placeholder='{"schemaVersion":1,"planDigest":"…","target":{"serverId":"…","guestType":"ct","guestId":101,"instanceId":"…"},"effectState":"ambiguous","observedAt":"2026-12-21T12:00:00Z","checks":[{"code":"manual-review","passed":false,"detail":"Preuve à documenter"}]}'></textarea>
          </label>
          <button class="primary-button" :disabled="reconciliationSubmitting || !reconciliationReceiptText.trim()" @click="submitLifecycleReconciliation">{{ reconciliationSubmitting ? 'Enregistrement…' : 'Enregistrer la décision' }}</button>
        </div>
      </section>
      <p class="notice">Les boutons d’exécution et de reprise ne sont pas disponibles : aucun job distant ne peut être démarré dans cette version.</p>
    </div>
  </section>

  <p class="footer-note">ProxUI · Le catalogue est informatif. Aucune installation, suppression ou reconfiguration n’est déclenchée depuis cet écran.</p>
</main>
</template>

<style scoped>
.his-lifecycle-planner { margin:1.5rem 0; display:grid; gap:1rem; }
.his-approval-panel { display:grid; gap:.75rem; padding:1rem; border:1px solid var(--surface-border); border-radius:.6rem; }
.his-approval-panel label:not(.his-option-check) { display:grid; gap:.4rem; }
.his-approval-panel input[type=text] { max-width:32rem; padding:.6rem; border:1px solid var(--surface-border); border-radius:.4rem; background:var(--surface-card); color:inherit; }
.his-dependency-graph { margin-bottom:1.5rem; display:grid; gap:1rem; }
.his-inventory-overview { margin-bottom:1.5rem; display:grid; gap:.75rem; }
.his-runtime-overview { margin-bottom:1.5rem; display:grid; gap:.75rem; }
.his-runtime-coverage,.his-embedded-discovery { display:grid; gap:.45rem; padding:.75rem; border:1px solid var(--surface-border); border-radius:.6rem; font-size:.85rem; }
.his-runtime-coverage ul { margin:0; padding-left:1.2rem; }
.his-embedded-discovery article { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:.4rem; padding:.4rem 0; border-top:1px solid var(--surface-border); }
.his-runtime-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr)); gap:.8rem; }
.his-runtime-card { display:grid; gap:.7rem; padding:.85rem; border:1px solid var(--surface-border); border-radius:.6rem; }
.his-runtime-heading,.his-runtime-dimensions>div { display:flex; justify-content:space-between; align-items:center; gap:.7rem; }
.his-runtime-heading small,.his-runtime-card>small { color:var(--text-color-secondary); overflow-wrap:anywhere; }
.his-runtime-dimensions { display:grid; gap:.45rem; font-size:.85rem; }
.runtime-fresh { color:#16a34a; }
.runtime-stale { color:#d97706; }
.runtime-unknown { color:var(--text-color-secondary); }
.his-inventory-servers { display:flex; flex-wrap:wrap; gap:.5rem; }
.inventory-server { padding:.35rem .6rem; border:1px solid var(--surface-border); border-radius:999px; font-size:.8rem; }
.his-inventory-panel { margin-top:.75rem; padding:.7rem; border:1px solid var(--surface-border); border-radius:.6rem; display:grid; gap:.4rem; }
.his-inventory-result { display:flex; flex-wrap:wrap; gap:.35rem .8rem; align-items:center; }
.his-inventory-result small { color:var(--text-color-secondary); }
.inventory-explanation { font-size:.78rem; margin:0; }
.inventory-state-present,.inventory-state-host-present { color:#16a34a; }
.inventory-state-absent,.inventory-state-host-absent { color:#d97706; }
.inventory-state-multiple,.inventory-state-unknown { color:#b45309; }
.inventory-state-untracked { color:var(--text-color-secondary); }
.dependency-chart { width:100%; height:560px; min-height:420px; }
.dependency-legend { display:flex; flex-wrap:wrap; gap:.9rem 1.4rem; color:var(--text-color-secondary); font-size:.85rem; }
.dependency-legend span { display:inline-flex; align-items:center; gap:.45rem; }
.legend-dot { display:inline-block; width:1.7rem; height:0; border-top:2px solid; }
.legend-dot.required { border-color:#16a34a; }
.legend-dot.conditional { border-color:#d97706; border-top-style:dashed; }
.legend-dot.integration { border-color:#0ea5e9; border-top-style:dotted; }
.legend-dot.deployment { border-color:#64748b; }
.dependency-note { font-size:.82rem; }
.his-service-title { display:flex; align-items:center; }
.his-select-label { display:flex; align-items:center; gap:.65rem; cursor:pointer; }
.his-select-label input,.his-option-check input { accent-color:var(--primary-color); width:1rem; height:1rem; }
.his-select-label h3 { margin:0 0 .2rem; }
.his-simulation { margin-top:1.5rem; display:grid; gap:1rem; }
.his-options { display:flex; flex-wrap:wrap; align-items:center; gap:1rem; }
.his-options label { display:grid; gap:.35rem; font-size:.9rem; }
.his-options select { min-width:170px; padding:.55rem .7rem; border:1px solid var(--surface-border); border-radius:8px; background:var(--surface-card); color:var(--text-color); }
.his-options .his-option-check { display:flex; align-items:center; gap:.45rem; }
.his-simulation-actions { display:flex; align-items:center; justify-content:space-between; gap:1rem; }
.simulation-banner { display:flex; flex-wrap:wrap; justify-content:space-between; gap:.75rem; padding:.8rem 1rem; border:1px solid var(--surface-border); border-radius:10px; background:var(--surface-ground); }
.simulation-banner span { color:var(--text-color-secondary); font-family:monospace; font-size:.85rem; }
.simulation-columns { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr)); gap:1.5rem; }
.simulation-columns h3,.simulation-subsection h3 { font-size:1rem; margin:.2rem 0 .75rem; }
.deployment-list,.detail-list { list-style:none; margin:0; padding:0; display:grid; gap:.55rem; }
.deployment-list li,.detail-list li { display:flex; align-items:center; gap:.65rem; }
.deployment-list li small,.detail-list li small { margin-left:auto; color:var(--text-color-secondary); font-size:.8rem; }
.detail-list li { align-items:flex-start; flex-direction:column; gap:.15rem; }
.detail-list li small { margin-left:0; }
.step-number { display:grid; place-items:center; width:1.65rem; height:1.65rem; border-radius:50%; background:var(--surface-ground); font-size:.8rem; }
.simulation-subsection { border-top:1px solid var(--surface-border); padding-top:.85rem; }
.review-required { border-left:3px solid #d97706; padding-left:.85rem; }
.primary-button { border:0; border-radius:8px; padding:.65rem 1rem; color:white; background:var(--primary-color); cursor:pointer; }
.primary-button:disabled { opacity:.5; cursor:not-allowed; }
.his-catalog-toolbar { display:flex; flex-wrap:wrap; align-items:end; gap:.8rem 1rem; margin:.8rem 0 1rem; }
.his-catalog-toolbar label { display:grid; gap:.35rem; font-size:.85rem; }
.his-catalog-toolbar input,.his-catalog-toolbar select { min-width:min(100%,240px); padding:.6rem .7rem; border:1px solid var(--surface-border); border-radius:8px; background:var(--surface-card); color:var(--text-color); }
.his-catalog-toolbar>span { margin-left:auto; font-size:.82rem; }
.his-backup-coverage { display:grid; gap:.45rem; margin-top:.6rem; padding:.65rem; border:1px solid var(--surface-border); border-radius:.55rem; }
.his-backup-coverage p { margin:.15rem 0; font-size:.8rem; }
.his-backup-target { border-top:1px solid var(--surface-border); padding-top:.45rem; font-size:.78rem; }
.his-backup-target ul { margin:.3rem 0 0; padding-left:1.2rem; }
.his-service-runtime { display:grid; gap:.4rem; padding:.65rem; border:1px solid var(--surface-border); border-radius:.55rem; font-size:.8rem; }
.his-service-runtime>div { display:flex; flex-wrap:wrap; justify-content:space-between; gap:.3rem .8rem; }
.his-service-runtime small { flex-basis:100%; color:var(--text-color-secondary); }
.his-service-tags { display:flex; flex-wrap:wrap; gap:.35rem; }
.his-category-chip,.his-tag { border:1px solid var(--surface-border); border-radius:999px; padding:.2rem .55rem; font-size:.72rem; }
.his-category-chip { font-weight:650; }
.his-tag { color:var(--text-color-secondary); }
.his-service-details { border-top:1px solid var(--surface-border); padding-top:.7rem; font-size:.82rem; }
.his-service-details summary { cursor:pointer; font-weight:600; }
.his-service-details>div { margin-top:.65rem; }
.his-service-details ul { margin:.3rem 0 0; padding-left:1.2rem; color:var(--text-color-secondary); }
.his-service-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr)); gap:1rem; }
.his-service-card { display:flex; flex-direction:column; gap:.85rem; }
.his-service-heading,.his-service-footer { display:flex; align-items:center; justify-content:space-between; gap:1rem; }
.his-service-heading h3 { margin:0 0 .2rem; }
.his-service-card p { margin:0; color:var(--text-color-secondary); line-height:1.55; }
.his-service-meta { display:grid; gap:.5rem; color:var(--text-color-secondary); font-size:.9rem; }
.his-service-meta code { color:var(--text-color); }
.his-service-footer { border-top:1px solid var(--surface-border); padding-top:.8rem; font-size:.85rem; }
.his-status-panel { border-top:1px solid var(--surface-border); padding-top:.8rem; display:grid; gap:.65rem; }
.his-status-actions,.his-service-routes { display:grid; gap:.35rem; margin-top:.55rem; padding:.6rem; border:1px solid var(--surface-border); border-radius:.55rem; }
.his-service-routes ul { margin:0; padding-left:1.2rem; }
.his-status-history { display:grid; gap:.6rem; margin-bottom:1rem; }
.his-transition-panel { display:grid; gap:.4rem; padding:.65rem; border:1px solid var(--surface-border); border-radius:.45rem; }
.his-transition-panel h3 { margin:0; font-size:.95rem; }
.his-transition-list { list-style:none; margin:0; padding:0; display:grid; gap:.35rem; }
.his-transition-list li { display:grid; gap:.15rem; padding:.45rem 0; border-top:1px solid var(--surface-border); }
.his-status-history-list { list-style:none; margin:0; padding:0; display:grid; gap:.4rem; }
.his-status-history-list li { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-start; gap:.6rem; padding:.55rem; border:1px solid var(--surface-border); border-radius:.4rem; }
.his-history-main { display:grid; gap:.15rem; min-width:0; }
.his-history-meta { display:flex; flex-wrap:wrap; gap:.35rem; font-size:.78rem; color:var(--text-color-secondary); }
.his-operator-diagnostics { display:grid; gap:.65rem; }
.operator-diagnostic-counts { display:flex; flex-wrap:wrap; gap:.35rem; }
.operator-finding-list { display:grid; gap:.4rem; margin:0; padding:0; list-style:none; }
.operator-finding-list li { display:flex; justify-content:space-between; align-items:flex-start; gap:.8rem; padding:.6rem; border-left:3px solid var(--surface-border); background:var(--surface-ground); border-radius:.35rem; }
.operator-finding-list li.finding-critical { border-left-color:var(--red-500); }
.operator-finding-list li.finding-warning { border-left-color:var(--orange-500); }
.operator-finding-list li div { display:grid; gap:.2rem; }
.operator-finding-actions { display:grid; justify-items:end; gap:.25rem; flex:0 0 auto; }
.operator-review-status { display:grid; justify-items:end; gap:.15rem; }
.operator-change-review-actions { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:.45rem; }
.operator-change-plan-draft { display:grid; gap:.65rem; margin-top:.75rem; padding:.75rem; border:1px solid var(--border); border-radius:12px; }
.operator-change-plan-draft label { display:grid; gap:.25rem; font-size:.85rem; }
.operator-change-plan-draft input,.operator-change-plan-draft select { width:100%; min-width:0; }
.operator-change-plan-summary { display:grid; gap:.5rem; }
.operator-review-status small { font-size:.72rem; white-space:nowrap; }
.operator-finding-list small { font-size:.8rem; }
.operator-proposals { display:grid; gap:.55rem; border-top:1px solid var(--surface-border); padding-top:.8rem; }
.operator-proposals h3 { margin:0; font-size:1rem; }
.operator-proposal { border:1px solid var(--surface-border); border-radius:.45rem; padding:.65rem; }
.operator-proposal summary { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.5rem; cursor:pointer; }
.operator-proposal p { margin:.6rem 0; color:var(--text-color-secondary); }
.operator-proposal ol { margin:.4rem 0; padding-left:1.3rem; display:grid; gap:.25rem; }
.his-route-inventory { display:grid; gap:.45rem; margin-top:.65rem; padding:.7rem; border:1px solid var(--surface-border); border-radius:.6rem; }
.his-route-heading { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.5rem; }
.his-route-domain-list,.his-route-cert-list { display:grid; gap:.3rem; margin:0; padding-left:1.2rem; }
.his-route-cert-list li { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:.25rem .5rem; align-items:center; }
.his-route-cert-list small { grid-column:1 / -1; color:var(--text-color-secondary); }
.his-status-result { display:flex; align-items:center; justify-content:space-between; gap:.8rem; }
.status-chip { border-radius:999px; padding:.25rem .6rem; font-size:.78rem; background:var(--surface-ground); }
.status-running,.state-running { color:#16a34a; }
.status-queued,.status-succeeded,.state-unknown { color:var(--text-color-secondary); }
.status-failed,.state-failed,.state-degraded { color:#dc2626; }
.state-stopped,.state-not_found { color:#d97706; }
.his-status-result small { color:var(--text-color-secondary); }
.his-component-list { list-style:none; margin:0; padding:0; display:grid; gap:.35rem; }
.his-component-list li { display:flex; justify-content:space-between; gap:.75rem; font-size:.85rem; }
.his-component-list strong { font-weight:600; }
.status-error { color:#dc2626; font-size:.85rem; margin:0; }
.his-service-footer strong { color:var(--text-color-secondary); font-size:.8rem; }
.his-preprod-panel,.his-preprod-card { display:grid; gap:.7rem; }
.his-preprod-card { padding:.8rem; border:1px solid var(--surface-border); border-radius:.6rem; }
.his-preprod-heading { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-start; gap:.6rem; }
.his-preprod-heading>div,.his-preprod-meta { display:grid; gap:.25rem; min-width:0; }
.his-preprod-meta { color:var(--text-color-secondary); font-size:.8rem; overflow-wrap:anywhere; }
.his-preprod-meta code,.his-preprod-checks code { overflow-wrap:anywhere; word-break:break-all; }
.his-preprod-checks { display:grid; gap:.35rem; padding:0; margin:.6rem 0 0; list-style:none; }
.his-preprod-checks li { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:.25rem .6rem; padding:.45rem 0; border-top:1px solid var(--surface-border); }
.his-preprod-checks code { grid-column:1 / -1; font-size:.7rem; color:var(--text-color-secondary); }
.his-preprod-decision { display:grid; gap:.45rem; border-top:1px solid var(--surface-border); padding-top:.7rem; }
.his-preprod-decision input { width:100%; min-width:0; }
@media(max-width:600px) { .his-service-heading,.his-service-footer { align-items:flex-start; flex-direction:column; } }
</style>

<style scoped>
.his-tabs{display:flex;flex-wrap:wrap;gap:.25rem;margin:0 0 1.25rem;border-bottom:1px solid #1e293b}
.his-tabs button{border:0;border-bottom:2px solid transparent;background:transparent;color:#93c5fd;padding:.6rem .9rem;cursor:pointer}
.his-tabs button.active{color:#fff;border-bottom-color:#3b82f6}
</style>
