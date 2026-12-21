<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api, apiError } from '../services/api'
import { useAuthStore } from '../stores/auth'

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
  execution: 'catalog-only'
}
const router = useRouter()
const auth = useAuthStore()
const services = ref<HisService[]>([])
const executionReady = ref(false)
const executionMessage = ref('')
const statusReady = ref(false)
const statusMessage = ref('')
const statusServices = ref<string[]>([])
type HisStatusState = 'running' | 'stopped' | 'degraded' | 'not_found' | 'unknown' | 'failed'
type HisStatusJob = {
  jobId: string
  requestId: string
  serviceId: string
  operation: 'status'
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  createdAt: string
  updatedAt: string
  result?: { schemaVersion: 1; requestId: string; result: { schemaVersion: 1; serviceId: string; operation: 'status'; guestId: number; state: HisStatusState; components: Array<{ name: string; state: HisStatusState }>; observedAt: string } }
  error?: string
}
const statusJobs = ref<Record<string, HisStatusJob>>({})
const statusLoading = ref<Record<string, boolean>>({})
const statusErrors = ref<Record<string, string>>({})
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
const riskLabels: Record<HisService['risk'], string> = {
  low: 'Faible',
  moderate: 'Modéré',
  high: 'Élevé',
  destructive: 'Destructif',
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
    error.value = apiError(e, 'Impossible de charger le catalogue HIS.')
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
async function queryStatus(service: HisService) {
  if (!canQueryStatus(service) || statusLoading.value[service.id]) return
  statusLoading.value[service.id] = true
  statusErrors.value[service.id] = ''
  try {
    const response = await api.post<{ job: HisStatusJob }>('/his/services/' + encodeURIComponent(service.id) + '/status', {})
    statusJobs.value[service.id] = response.data.job
    void pollStatus(service.id, response.data.job.jobId)
  } catch (e) {
    statusErrors.value[service.id] = apiError(e, 'Impossible de lancer la sonde de statut.')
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
    const response = await api.get<{ job: HisStatusJob }>('/his/jobs/' + encodeURIComponent(jobId))
    const job = response.data.job
    statusJobs.value[serviceId] = job
    if (job.status === 'succeeded' || job.status === 'failed') {
      statusLoading.value[serviceId] = false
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
    statusErrors.value[serviceId] = apiError(e, 'Impossible de récupérer le résultat de la sonde.')
    statusLoading.value[serviceId] = false
  }
}
onMounted(() => void loadServices())
onUnmounted(() => {
  viewActive = false
  for (const timer of pollTimers.values()) clearTimeout(timer)
  pollTimers.clear()
})
</script>

<template>
<main class="dashboard">
  <header class="topbar">
    <div>
      <p class="eyebrow">PROXUI / GESTION DES SERVICES</p>
      <h1>Catalogue HIS</h1>
      <p class="muted">Services et composants gérés par l’installateur HIS sur ton infrastructure.</p>
    </div>
    <div class="topbar-actions">
      <button class="text-button" @click="router.push('/')">Vue d’ensemble</button>
      <button v-if="auth.user?.role === 'admin'" class="text-button" @click="router.push('/audit')">Journal d’audit</button>
      <button class="text-button" @click="loadServices" :disabled="loading">{{ loading ? 'Chargement…' : 'Actualiser' }}</button>
    </div>
  </header>

  <section class="welcome-card">
    <div>
      <p class="eyebrow">INTÉGRATION HIS</p>
      <h2>{{ services.length }} composants référencés</h2>
      <p class="muted">Le catalogue décrit les possibilités connues de HIS. Il ne lance aucune commande.</p>
    </div>
    <span class="role-label">{{ statusReady ? 'Sondes de statut actives' : 'Lecture seule' }}</span>
  </section>

  <p v-if="!statusReady" class="notice" role="status">
    {{ statusMessage || 'Agent HIS non configuré : les sondes de statut restent désactivées.' }}
    {{ executionMessage }}
  </p>
  <p v-else class="notice" role="status">{{ statusMessage }} Les opérations d’installation, reconfiguration et suppression restent désactivées.</p>
  <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>
  <p v-if="loading && !services.length" class="muted">Chargement du catalogue…</p>
  <section v-else class="resource-inventory">
    <div class="section-heading">
      <div><p class="eyebrow">INVENTAIRE LOGICIEL</p><h2>Services HIS</h2></div>
      <small class="muted">{{ services.length }} entrées</small>
    </div>
    <div class="his-service-grid">
      <article v-for="service in services" :key="service.id" class="panel his-service-card">
        <div class="his-service-heading">
          <div><h3>{{ service.name }}</h3><small class="muted">{{ service.id }}</small></div>
          <span class="role-label">{{ riskLabels[service.risk] }}</span>
        </div>
        <p>{{ service.description }}</p>
        <div class="his-service-meta">
          <span>{{ kindLabels[service.kind] }}</span>
          <span>{{ guestLabel(service) }}</span>
          <span v-if="service.configKey">Variable : <code>{{ service.configKey }}</code></span>
          <span v-else-if="service.configSource === 'runtime-registry'">Configuration : registre dynamique des applications</span>
          <span>Défaut HIS : {{ modeLabels[String(service.defaultMode)] ?? String(service.defaultMode) }}</span>
        </div>
        <div v-if="canQueryStatus(service)" class="his-status-panel">
          <div class="his-status-actions">
            <button class="text-button" :disabled="statusLoading[service.id]" @click="queryStatus(service)">
              {{ statusLoading[service.id] ? 'Interrogation…' : 'Interroger le statut' }}
            </button>
            <span v-if="statusJobs[service.id]" class="status-chip" :class="'status-' + statusJobs[service.id].status">
              {{ jobStateLabels[statusJobs[service.id].status] }}
            </span>
          </div>
          <p v-if="statusErrors[service.id]" class="status-error" role="alert">{{ statusErrors[service.id] }}</p>
          <template v-if="statusJobs[service.id]?.status === 'succeeded' && statusJobs[service.id]?.result">
            <div class="his-status-result">
              <strong :class="'state-' + statusJobs[service.id].result!.result.state">
                {{ stateLabels[statusJobs[service.id].result!.result.state] }}
              </strong>
              <small>Invité {{ statusJobs[service.id].result!.result.guestId }} · {{ new Date(statusJobs[service.id].result!.result.observedAt).toLocaleTimeString() }}</small>
            </div>
            <ul v-if="statusJobs[service.id].result!.result.components.length" class="his-component-list">
              <li v-for="component in statusJobs[service.id].result!.result.components" :key="component.name">
                <span>{{ component.name }}</span><strong :class="'state-' + component.state">{{ stateLabels[component.state] }}</strong>
              </li>
            </ul>
          </template>
          <p v-else-if="statusJobs[service.id]?.status === 'failed'" class="status-error">La sonde a échoué : {{ statusJobs[service.id].error || 'erreur inconnue' }}</p>
        </div>
        <div v-else class="his-service-footer">
          <span class="muted">{{ service.configurable ? 'Paramétrable dans HIS' : 'Configuration fixe' }}</span>
          <strong>{{ !statusReady ? 'Statut non disponible' : statusServiceIds.has(service.id) ? 'Sonde non annoncée par l’agent' : 'Sonde non exposée' }}</strong>
        </div>
      </article>
    </div>
  </section>
  <p class="footer-note">ProxUI · Le catalogue est informatif. Aucune installation, suppression ou reconfiguration n’est déclenchée depuis cet écran.</p>
</main>
</template>

<style scoped>
.his-service-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr)); gap:1rem; }
.his-service-card { display:flex; flex-direction:column; gap:.85rem; }
.his-service-heading,.his-service-footer { display:flex; align-items:center; justify-content:space-between; gap:1rem; }
.his-service-heading h3 { margin:0 0 .2rem; }
.his-service-card p { margin:0; color:var(--text-color-secondary); line-height:1.55; }
.his-service-meta { display:grid; gap:.5rem; color:var(--text-color-secondary); font-size:.9rem; }
.his-service-meta code { color:var(--text-color); }
.his-service-footer { border-top:1px solid var(--surface-border); padding-top:.8rem; font-size:.85rem; }
.his-status-panel { border-top:1px solid var(--surface-border); padding-top:.8rem; display:grid; gap:.65rem; }
.his-status-actions,.his-status-result { display:flex; align-items:center; justify-content:space-between; gap:.8rem; }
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
@media(max-width:600px) { .his-service-heading,.his-service-footer { align-items:flex-start; flex-direction:column; } }
</style>
