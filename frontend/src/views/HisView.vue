<script setup lang="ts">
import { onMounted, ref } from 'vue'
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
  configKey: string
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
    const response = await api.get<{ executionReady: boolean; executionMessage: string; services: HisService[] }>('/his/services')
    services.value = response.data.services
    executionReady.value = response.data.executionReady
    executionMessage.value = response.data.executionMessage
  } catch (e) {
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
onMounted(() => void loadServices())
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
    <span class="role-label">{{ executionReady ? 'Agent disponible' : 'Lecture seule' }}</span>
  </section>

  <p v-if="!executionReady" class="notice" role="status">
    {{ executionMessage || 'Agent HIS non configuré : les opérations restent désactivées.' }}
    L’agent sécurisé et ses wrappers audités ne sont pas encore installés.
  </p>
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
          <span>Variable : <code>{{ service.configKey }}</code></span>
          <span>Défaut HIS : {{ modeLabels[String(service.defaultMode)] ?? String(service.defaultMode) }}</span>
        </div>
        <div class="his-service-footer">
          <span class="muted">{{ service.configurable ? 'Paramétrable dans HIS' : 'Configuration fixe' }}</span>
          <strong>Exécution désactivée</strong>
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
.his-service-footer strong { color:var(--text-color-secondary); font-size:.8rem; }
@media(max-width:600px) { .his-service-heading,.his-service-footer { align-items:flex-start; flex-direction:column; } }
</style>
