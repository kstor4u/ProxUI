<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { apiError } from '../services/api'
import {
  getApplicationDeploymentPlan,
  listApplicationDeploymentPlans,
  downloadApplicationDeploymentPlanExport,
  listApplicationDeploymentPlanEvents,
  type ApplicationDeploymentPlanEvent,
  type ApplicationDeploymentPlan,
} from '../services/applicationDeployments'
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'

const { t } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const plans = ref<ApplicationDeploymentPlan[]>([])
const selected = ref<ApplicationDeploymentPlan | null>(null)
const timeline = ref<ApplicationDeploymentPlanEvent[]>([])
const loading = ref(false)
const detailLoading = ref(false)
const error = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    plans.value = await listApplicationDeploymentPlans()
    if (selected.value) {
      selected.value = plans.value.find((plan) => plan._id === selected.value?._id) ?? null
    }
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger l’historique des prévisualisations.'))
  } finally { loading.value = false }
}

async function openPlan(plan: ApplicationDeploymentPlan) {
  detailLoading.value = true
  error.value = ''
  try {
    selected.value = await getApplicationDeploymentPlan(plan._id)
    timeline.value = await listApplicationDeploymentPlanEvents(plan._id)
  }
  catch (cause) { error.value = apiError(cause, t('Impossible de charger cette prévisualisation.')) }
  finally { detailLoading.value = false }
}

function eventLabel(type: ApplicationDeploymentPlanEvent['type']) {
  return t(({ 'preview.created': 'Prévisualisation créée', 'preview.reused': 'Prévisualisation réutilisée', 'preview.invalidated': 'Prévisualisation invalidée', 'preview.expired': 'Prévisualisation expirée' })[type])
}

function statusLabel(status: ApplicationDeploymentPlan['status']) {
  return t(({ preview: 'Prévisualisation fraîche', blocked: 'Bloquée', invalidated: 'Invalidée', expired: 'Expirée' })[status])
}

async function download(format: 'json' | 'markdown') {
  if (!selected.value) return
  error.value = ''
  try { await downloadApplicationDeploymentPlanExport(selected.value._id, format) }
  catch (cause) { error.value = apiError(cause, t('Impossible de générer cet export.')) }
}

async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}
onMounted(load)
</script>

<template>
  <main class="dashboard deployment-history-view">
    <header class="topbar">
      <div>
        <p class="eyebrow">PROXOS / V0.9</p>
        <h1>{{ t('Historique des déploiements') }}</h1>
        <p class="muted">{{ t('Prévisualisations conservées, état de fraîcheur et effets prévus. Aucun déploiement n’est exécuté depuis cette vue.') }}</p>
      </div>
      <div class="topbar-actions">
        <LocaleSwitcher />
        <button class="text-button" type="button" @click="router.push('/catalog')">{{ t('Catalogue') }}</button>
        <button class="text-button" type="button" @click="router.push('/')">{{ t('Tableau de bord') }}</button>
        <button class="text-button" type="button" @click="logout">{{ t('Déconnexion') }}</button>
      </div>
    </header>

    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>

    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('PRÉVISUALISATIONS') }}</p><h2>{{ plans.length }}</h2></div>
        <button class="primary-button" type="button" :disabled="loading" @click="load">{{ t(loading ? 'Chargement…' : 'Actualiser') }}</button>
      </div>
      <p v-if="loading" class="muted" role="status">{{ t('Chargement…') }}</p>
      <div v-else-if="plans.length" class="plan-list">
        <button v-for="plan in plans" :key="plan._id" class="plan-row" type="button" @click="openPlan(plan)">
          <span>
            <strong>{{ plan.preview.template.appId }} · {{ plan.preview.template.version }}</strong>
            <small>{{ plan.preview.target.serverId }} / {{ plan.preview.target.node }} · {{ plan.preview.target.guestType.toUpperCase() }} {{ plan.preview.target.guestId }}</small>
          </span>
          <span class="plan-status" :class="'status-' + plan.status">{{ statusLabel(plan.status) }}</span>
        </button>
      </div>
      <p v-else class="muted">{{ t('Aucune prévisualisation enregistrée.') }}</p>
    </section>

    <section v-if="selected" class="panel plan-detail">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('DOSSIER DE PRÉVISUALISATION') }}</p><h2>{{ selected.preview.template.appId }} · {{ selected.preview.template.version }}</h2></div>
        <button class="text-button" type="button" @click="selected = null">{{ t('Fermer') }}</button>
      </div>
      <p v-if="detailLoading" class="muted" role="status">{{ t('Chargement…') }}</p>
      <template v-else>
        <p><strong>{{ statusLabel(selected.status) }}</strong> · {{ t('Expire le') }} {{ new Date(selected.expiresAt).toLocaleString() }}</p>
        <p class="muted">{{ t('Empreinte du plan') }}: {{ selected.planDigest }}</p>
        <div class="export-actions">
          <button class="text-button" type="button" @click="download('json')">{{ t('Exporter JSON') }}</button>
          <button class="text-button" type="button" @click="download('markdown')">{{ t('Exporter Markdown') }}</button>
        </div>
        <section class="timeline-section">
          <h3>{{ t('Historique des événements') }}</h3>
          <ol v-if="timeline.length" class="timeline-list">
            <li v-for="event in timeline" :key="event._id">
              <strong>{{ eventLabel(event.type) }}</strong>
              <time :datetime="event.occurredAt">{{ new Date(event.occurredAt).toLocaleString() }}</time>
              <small v-if="event.staleReasons.length">{{ t('Motifs') }}: {{ event.staleReasons.join(', ') }}</small>
            </li>
          </ol>
          <p v-else class="muted">{{ t('Aucun événement enregistré.') }}</p>
        </section>
        <div class="check-list">
          <div v-for="check in selected.preview.checks" :key="check.code" class="check-row">
            <strong>{{ check.code }}</strong>
            <span :class="'check-' + check.state">{{ t(check.state) }}</span>
            <p>{{ check.summary }}</p>
          </div>
        </div>
        <div class="plan-detail-grid">
          <div><h3>{{ t('Effets prévus') }}</h3><ul><li v-for="item in selected.preview.effects" :key="item">{{ item }}</li></ul></div>
          <div><h3>{{ t('Risques') }}</h3><ul><li v-for="item in selected.preview.risks" :key="item">{{ item }}</li></ul></div>
          <div><h3>{{ t('Retour arrière') }}</h3><ul><li v-for="item in selected.preview.rollback" :key="item">{{ item }}</li></ul></div>
        </div>
        <p class="hint">{{ t('Cette page est consultative. Une prévisualisation fraîche ne vaut pas approbation et ne déclenche aucune opération.') }}</p>
      </template>
    </section>
  </main>
</template>

<style scoped>
.plan-list{display:grid}
.plan-row{display:flex;justify-content:space-between;align-items:center;gap:1rem;width:100%;padding:.9rem 0;text-align:left;border:0;border-bottom:1px solid var(--surface-border);background:transparent;color:var(--text-color);cursor:pointer}
.plan-row span:first-child{display:grid;gap:.3rem}
.plan-row small,.muted{color:var(--text-color-secondary);overflow-wrap:anywhere}
.plan-status,.check-passed{color:var(--success-color,#15803d)}
.status-blocked,.check-blocked{color:var(--danger-color,#dc2626)}
.status-invalidated,.status-expired,.check-unknown{color:var(--warning-color,#d97706)}
.plan-detail{margin-top:1rem}\n.export-actions{display:flex;flex-wrap:wrap;gap:.6rem;margin:.75rem 0}
.timeline-section{margin:1rem 0}
.timeline-list{display:grid;gap:.6rem;padding-left:1.3rem}
.timeline-list li{display:grid;gap:.2rem}
.timeline-list time,.timeline-list small{color:var(--text-color-secondary)}
.check-list{display:grid;gap:.5rem}
.check-row{display:grid;grid-template-columns:minmax(100px,160px) minmax(80px,120px) 1fr;gap:.5rem;align-items:start;padding:.6rem 0;border-bottom:1px solid var(--surface-border)}
.check-row p{margin:0;color:var(--text-color-secondary)}
.plan-detail-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1rem;margin-top:1rem}
.plan-detail-grid ul{padding-left:1.2rem}
@media(max-width:640px){.check-row{grid-template-columns:1fr}.plan-row{align-items:flex-start;flex-direction:column}}
</style>
