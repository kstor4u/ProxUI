<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { api, apiError } from '../services/api'
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'

type Service = { id: string; name: string; kind: 'ct' | 'vm' | 'host' | 'embedded' | 'dynamic'; guestId?: number }
type Server = { id: string; name: string }
type Instance = { serviceId: string; instanceId: string; source: string; guest: { serverId: string; type: 'ct' | 'vm'; id: number }; observations: { version?: { value: string; observedAt: string; maxAgeSeconds: number } } }
type Policy = { serviceId: string; sourceKind: string; sourceId: string; enabled: boolean }
type Plan = {
  _id: string; digest: string; state: 'draft' | 'approved' | 'invalidated'; expiresAt: string
  content: {
    target: { serviceId: string; instanceId: string; node: string; guestType: string; guestId: number }
    versions: { installed: { value: string; source: string }; available: { value: string } }
    preconditions: { id: string; met: boolean }[]
    risks: { level: string; notes: string[] }
    rollback: string[]
  }
}

const { t, locale } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const isAdmin = computed(() => auth.user?.role === 'admin')

const services = ref<Service[]>([])
const servers = ref<Server[]>([])
const instances = ref<Instance[]>([])
const policies = ref<Policy[]>([])
const plans = ref<Plan[]>([])
const busy = ref(false)
const error = ref('')
const notice = ref('')
const diagnostic = ref<{ status: string; checks: Record<string, string> } | null>(null)

const form = ref({ serviceId: '', instanceId: '', serverId: '', guestType: 'ct' as 'ct' | 'vm', guestId: 100, version: '' })
const declarable = computed(() => services.value.filter((item) => item.kind === 'ct' || item.kind === 'vm' || item.kind === 'dynamic'))
watch(() => form.value.serviceId, (id) => {
  const service = services.value.find((item) => item.id === id)
  if (!service) return
  if (service.kind === 'ct' || service.kind === 'vm') form.value.guestType = service.kind
  if (service.guestId) form.value.guestId = service.guestId
  if (!form.value.instanceId) form.value.instanceId = service.id
})

const usableSources = (instance: Instance) => policies.value.filter((policy) => policy.serviceId === instance.serviceId && policy.enabled && (policy.sourceKind === 'github-release' || policy.sourceKind === 'oci-registry'))
const serverName = (id: string) => servers.value.find((item) => item.id === id)?.name ?? id
const formatDate = (value: string) => new Date(value).toLocaleString(locale.value === 'en' ? 'en-US' : 'fr-FR')
const stateLabel = { draft: 'Brouillon', approved: 'Approuvé', invalidated: 'Invalidé' }
const preconditionLabel: Record<string, string> = {
  'target-in-inventory': 'Cible visible dans Proxmox',
  'versions-fresh': 'Versions récentes',
  'backup-policy-enabled': 'Politique de sauvegarde activée',
}

async function load() {
  error.value = ''
  try {
    const [catalog, serverList, instanceList, sources, planList] = await Promise.all([
      api.get<{ services: Service[] }>('/his/services'),
      api.get<{ servers: Server[] }>('/proxmox/servers'),
      api.get<{ instances: Instance[] }>('/his/maintenance-plans/instances'),
      api.get<{ policies: Policy[] }>('/his/version-sources'),
      api.get<{ plans: Plan[] }>('/his/maintenance-plans'),
    ])
    services.value = catalog.data.services
    servers.value = serverList.data.servers
    instances.value = instanceList.data.instances
    policies.value = sources.data.policies
    plans.value = planList.data.plans
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger la maintenance.'))
  }
}

async function run(action: () => Promise<unknown>, success: string) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await action()
    await load()
    notice.value = t(success)
  } catch (cause) {
    const message = apiError(cause, t('Action impossible.'))
    await load()
    error.value = message
  } finally { busy.value = false }
}

const declare = () => run(() => api.put('/his/maintenance-plans/instances', form.value), 'Version déclarée, valable 7 jours.')
const remove = (instance: Instance) => run(() => api.delete('/his/maintenance-plans/instances/' + encodeURIComponent(instance.guest.serverId) + '/' + encodeURIComponent(instance.instanceId)), 'Déclaration retirée.')
const prepare = (instance: Instance, policy: Policy) => run(() => api.post('/his/maintenance-plans', { instanceId: instance.instanceId, sourceKind: policy.sourceKind, sourceId: policy.sourceId }), 'Plan préparé.')
const approve = (plan: Plan) => run(() => api.post('/his/maintenance-plans/' + encodeURIComponent(plan._id) + '/approve', { digest: plan.digest }), 'Plan approuvé. Rien n’est exécuté.')

async function loadDiagnostic() {
  error.value = ''
  try {
    diagnostic.value = (await api.get<{ status: string; checks: Record<string, string> }>('/health/diagnostic')).data
  } catch (cause) { error.value = apiError(cause, t('Diagnostic indisponible.')) }
}

async function downloadDossier() {
  error.value = ''
  try {
    const response = await api.get('/his/operations-dossier')
    const url = URL.createObjectURL(new Blob([JSON.stringify(response.data, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'proxui-dossier-' + new Date().toISOString().slice(0, 10) + '.json'
    link.click()
    URL.revokeObjectURL(url)
  } catch (cause) { error.value = apiError(cause, t('Export impossible.')) }
}

onMounted(load)
</script>

<template>
  <main class="dashboard">
    <header class="topbar">
      <div>
        <p class="eyebrow">PROXOS / V0.8</p>
        <h1>{{ t('Maintenance') }}</h1>
        <p class="muted">{{ t('Préparer une mise à jour sans rien exécuter.') }}</p>
      </div>
      <div class="topbar-actions">
        <LocaleSwitcher />
        <button class="text-button" type="button" @click="router.push('/')">{{ t('Tableau de bord') }}</button>
        <button class="text-button" type="button" @click="router.push('/his')">{{ t('Services HIS') }}</button>
      </div>
    </header>

    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice success-notice" role="status">{{ notice }}</p>

    <section class="panel">
      <div class="section-heading"><h2>{{ t('Versions installées') }}</h2></div>
      <p class="muted">{{ t('Saisie manuelle, marquée « déclarée » et valable 7 jours. Elle ne prouve pas que le service fonctionne.') }}</p>
      <form v-if="isAdmin" class="maintenance-form" @submit.prevent="declare">
        <label>{{ t('Service') }}<select v-model="form.serviceId" required><option v-for="service in declarable" :key="service.id" :value="service.id">{{ service.name }}</option></select></label>
        <label>{{ t('Nom de l’instance') }}<input v-model.trim="form.instanceId" required maxlength="128" /></label>
        <label>{{ t('Serveur') }}<select v-model="form.serverId" required><option v-for="server in servers" :key="server.id" :value="server.id">{{ server.name }}</option></select></label>
        <label>{{ t('Type d’invité') }}<select v-model="form.guestType"><option value="ct">CT</option><option value="vm">VM</option></select></label>
        <label>{{ t('ID de l’invité') }}<input v-model.number="form.guestId" type="number" min="100" max="999999" required /></label>
        <label>{{ t('Version installée') }}<input v-model.trim="form.version" required maxlength="128" placeholder="1.2.3" /></label>
        <button class="primary-button" type="submit" :disabled="busy">{{ t('Déclarer') }}</button>
      </form>
      <article v-for="instance in instances" :key="instance.guest.serverId + ':' + instance.instanceId" class="maintenance-row">
        <div>
          <strong>{{ instance.instanceId }} · {{ instance.observations.version?.value ?? t('Version inconnue') }}</strong>
          <small class="muted">{{ instance.serviceId }} · {{ serverName(instance.guest.serverId) }} · {{ instance.guest.type.toUpperCase() }} {{ instance.guest.id }} · {{ instance.source }}</small>
          <small v-if="instance.observations.version" class="muted">{{ formatDate(instance.observations.version.observedAt) }}</small>
          <small v-if="!usableSources(instance).length" class="muted">{{ t('Active une source de versions pour ce service dans Services HIS.') }}</small>
        </div>
        <div v-if="isAdmin" class="maintenance-actions">
          <button v-for="policy in usableSources(instance)" :key="policy.sourceKind + policy.sourceId" class="text-button" type="button" :disabled="busy" @click="prepare(instance, policy)">{{ t('Préparer un plan') }} · {{ policy.sourceId }}</button>
          <button v-if="instance.source === 'operator-declared'" class="text-button" type="button" :disabled="busy" @click="remove(instance)">{{ t('Retirer') }}</button>
        </div>
      </article>
      <p v-if="!instances.length" class="muted">{{ t('Aucune instance enregistrée.') }}</p>
    </section>

    <section class="panel">
      <div class="section-heading"><h2>{{ t('Plans de maintenance') }}</h2></div>
      <article v-for="plan in plans" :key="plan._id" class="maintenance-row">
        <div>
          <strong>{{ plan.content.target.instanceId }} : {{ plan.content.versions.installed.value }} → {{ plan.content.versions.available.value }}</strong>
          <small class="muted">{{ plan.content.target.node }} · {{ plan.content.target.guestType.toUpperCase() }} {{ plan.content.target.guestId }} · {{ t(stateLabel[plan.state]) }} · {{ t('Expire le') }} {{ formatDate(plan.expiresAt) }}</small>
          <small v-for="item in plan.content.preconditions" :key="item.id" :class="item.met ? 'muted' : 'status-error'">{{ item.met ? '✓' : '✗' }} {{ t(preconditionLabel[item.id] ?? item.id) }}</small>
          <details>
            <summary>{{ t('Risques et retour arrière') }}</summary>
            <ul><li v-for="note in plan.content.risks.notes" :key="note">{{ note }}</li></ul>
            <ol><li v-for="step in plan.content.rollback" :key="step">{{ step }}</li></ol>
          </details>
        </div>
        <button v-if="isAdmin && plan.state === 'draft' && plan.content.preconditions.every((item) => item.met)" class="primary-button" type="button" :disabled="busy" @click="approve(plan)">{{ t('Approuver') }}</button>
      </article>
      <p v-if="!plans.length" class="muted">{{ t('Aucun plan en cours.') }}</p>
    </section>

    <section v-if="isAdmin" class="panel">
      <div class="section-heading"><h2>{{ t('Diagnostic et dossier') }}</h2></div>
      <div class="maintenance-actions">
        <button class="text-button" type="button" @click="loadDiagnostic">{{ t('Lancer le diagnostic') }}</button>
        <button class="text-button" type="button" @click="downloadDossier">{{ t('Télécharger le dossier d’exploitation') }}</button>
      </div>
      <ul v-if="diagnostic"><li v-for="(state, name) in diagnostic.checks" :key="name">{{ name }} : {{ t(state) }}</li></ul>
    </section>
  </main>
</template>

<style scoped>
.maintenance-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:.75rem;align-items:end;margin:1rem 0}
.maintenance-form label{display:grid;gap:.35rem}
.maintenance-form input,.maintenance-form select{min-width:0;width:100%;padding:.6rem;border:1px solid var(--surface-border);border-radius:.5rem;background:var(--surface-ground);color:var(--text-color)}
.maintenance-row{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:1rem;padding:.75rem 0;border-bottom:1px solid var(--surface-border)}
.maintenance-row>div:first-child{display:grid;gap:.25rem;min-width:0;overflow-wrap:anywhere}
.maintenance-actions{display:flex;flex-wrap:wrap;gap:.75rem}
</style>
