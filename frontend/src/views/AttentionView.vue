<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { api, apiError } from '../services/api'
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'

type AttentionState = 'active' | 'acknowledged' | 'resolved' | 'unknown'
type AttentionSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info'
type AttentionEvent = {
  _id: string
  fingerprint: string
  source: string
  category: string
  code: string
  severity: AttentionSeverity
  target: { serverId: string; targetType: string; targetId: string }
  firstObservedAt: string
  lastObservedAt: string
  freshness: 'fresh' | 'stale' | 'unknown'
  coverage: 'complete' | 'partial' | 'unavailable'
  state: AttentionState
  summary: string
  sourceRef: { kind: string; id: string }
}
type AttentionResponse = { events: AttentionEvent[]; total: number; limit: number; offset: number }

const { t, locale } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const events = ref<AttentionEvent[]>([])
const total = ref(0)
const loading = ref(false)
const saving = ref('')
const error = ref('')
const success = ref('')
const stateFilter = ref('')
const severityFilter = ref('')
const sourceFilter = ref('')
const freshnessFilter = ref('')
const offset = ref(0)
const limit = 50
const canDecide = computed(() => auth.user?.role === 'admin')

function queryString() {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset.value) })
  if (stateFilter.value) params.set('state', stateFilter.value)
  if (severityFilter.value) params.set('severity', severityFilter.value)
  if (sourceFilter.value) params.set('source', sourceFilter.value)
  if (freshnessFilter.value) params.set('freshness', freshnessFilter.value)
  return params.toString()
}
async function load() {
  loading.value = true
  error.value = ''
  success.value = ''
  try {
    const response = await api.get<AttentionResponse>('/his/attention?' + queryString())
    events.value = response.data.events
    total.value = response.data.total
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger le centre d’attention.'))
  } finally { loading.value = false }
}
async function decide(event: AttentionEvent, action: 'acknowledge' | 'reopen') {
  if (!canDecide.value || saving.value) return
  saving.value = event._id
  error.value = ''
  success.value = ''
  try {
    await api.post('/his/attention/' + encodeURIComponent(event._id) + '/' + action, {
      expectedLastObservedAt: event.lastObservedAt,
    })
    success.value = t(action === 'acknowledge' ? 'Événement acquitté.' : 'Événement rouvert.')
    await load()
  } catch (cause) {
    error.value = apiError(cause, t('La décision n’a pas pu être enregistrée. Recharge les événements.'))
  } finally { saving.value = '' }
}
function formatDate(value: string) {
  return new Date(value).toLocaleString(locale.value === 'en' ? 'en-US' : 'fr-FR')
}
function resetFilters() {
  stateFilter.value = ''
  severityFilter.value = ''
  sourceFilter.value = ''
  freshnessFilter.value = ''
  offset.value = 0
  void load()
}
async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}
onMounted(load)
</script>

<template>
  <main class="dashboard attention-view">
    <header class="topbar">
      <div>
        <p class="eyebrow">PROXOS / V0.8</p>
        <h1>{{ t('Centre d’attention opérateur') }}</h1>
        <p class="muted">{{ t('Événements consolidés, fraîcheur des preuves et décisions de revue.') }}</p>
      </div>
      <div class="topbar-actions">
        <LocaleSwitcher />
        <button class="text-button" type="button" @click="router.push('/')">{{ t('Tableau de bord') }}</button>
        <button class="text-button" type="button" @click="router.push('/his')">{{ t('Services HIS') }}</button>
        <button class="text-button" type="button" @click="logout">{{ t('Déconnexion') }}</button>
      </div>
    </header>

    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>
    <p v-if="success" class="notice success-notice" role="status">{{ success }}</p>

    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('SUPERVISION') }}</p><h2>{{ total }} {{ t('événement(s)') }}</h2></div>
        <button class="primary-button" type="button" :disabled="loading" @click="load">{{ t(loading ? 'Chargement…' : 'Actualiser') }}</button>
      </div>
      <div class="attention-filters">
        <label>{{ t('État') }}
          <select v-model="stateFilter" @change="offset = 0; load()">
            <option value="">{{ t('Tous') }}</option><option value="active">{{ t('Actif') }}</option><option value="acknowledged">{{ t('Acquitté') }}</option><option value="resolved">{{ t('Résolu') }}</option><option value="unknown">{{ t('Inconnu') }}</option>
          </select>
        </label>
        <label>{{ t('Sévérité') }}
          <select v-model="severityFilter" @change="offset = 0; load()">
            <option value="">{{ t('Toutes') }}</option><option value="critical">{{ t('Critique') }}</option><option value="high">{{ t('Élevée') }}</option><option value="medium">{{ t('Moyenne') }}</option><option value="low">{{ t('Faible') }}</option><option value="info">{{ t('Information') }}</option>
          </select>
        </label>
        <label>{{ t('Source') }}
          <select v-model="sourceFilter" @change="offset = 0; load()">
            <option value="">{{ t('Toutes') }}</option><option value="proxmox">Proxmox</option><option value="his">HIS</option><option value="backup">{{ t('Sauvegarde') }}</option><option value="certificate">{{ t('Certificat') }}</option><option value="network">{{ t('Réseau') }}</option><option value="system">{{ t('Système') }}</option>
          </select>
        </label>
        <label>{{ t('Fraîcheur') }}
          <select v-model="freshnessFilter" @change="offset = 0; load()">
            <option value="">{{ t('Toutes') }}</option><option value="fresh">{{ t('Fraîche') }}</option><option value="stale">{{ t('Périmée') }}</option><option value="unknown">{{ t('Inconnue') }}</option>
          </select>
        </label>
        <button class="text-button" type="button" @click="resetFilters">{{ t('Réinitialiser') }}</button>
      </div>
      <p v-if="loading" class="muted" role="status">{{ t('Chargement…') }}</p>
      <div v-else-if="events.length" class="attention-list">
        <article v-for="event in events" :key="event._id" class="attention-row">
          <div class="attention-main">
            <div class="attention-heading">
              <strong>{{ event.summary }}</strong>
              <span class="attention-pill" :class="'severity-' + event.severity">{{ t(event.severity) }}</span>
              <span class="attention-pill">{{ t(event.state) }}</span>
            </div>
            <p class="muted">{{ event.code }} · {{ event.source }} / {{ event.category }}</p>
            <p>{{ event.target.serverId }} · {{ event.target.targetType }} {{ event.target.targetId }}</p>
            <small class="muted">{{ t('Première observation') }} : {{ formatDate(event.firstObservedAt) }} · {{ t('Dernière observation') }} : {{ formatDate(event.lastObservedAt) }}</small>
            <small class="muted">{{ t('Preuves') }} : {{ t(event.freshness) }} · {{ t(event.coverage) }} · {{ event.sourceRef.kind }} / {{ event.sourceRef.id }}</small>
          </div>
          <div v-if="canDecide" class="attention-actions">
            <button v-if="event.state === 'active' || event.state === 'unknown'" class="text-button" type="button" :disabled="saving === event._id" @click="decide(event, 'acknowledge')">{{ t('Acquitter') }}</button>
            <button v-else-if="event.state === 'acknowledged' || event.state === 'resolved'" class="text-button" type="button" :disabled="saving === event._id" @click="decide(event, 'reopen')">{{ t('Rouvrir') }}</button>
          </div>
        </article>
      </div>
      <p v-else-if="!loading" class="muted">{{ t('Aucun événement pour ces filtres.') }}</p>
      <div v-if="total > limit" class="attention-pagination">
        <button class="text-button" :disabled="offset === 0 || loading" @click="offset = Math.max(0, offset - limit); load()">{{ t('← Précédent') }}</button>
        <span>{{ offset + 1 }}–{{ Math.min(offset + limit, total) }} / {{ total }}</span>
        <button class="text-button" :disabled="offset + limit >= total || loading" @click="offset += limit; load()">{{ t('Suivant →') }}</button>
      </div>
      <p class="hint">{{ t('Un acquittement ne résout pas un incident. Une observation plus récente invalide toute décision devenue obsolète.') }}</p>
    </section>
  </main>
</template>

<style scoped>
.attention-filters{display:flex;flex-wrap:wrap;align-items:end;gap:.8rem;margin:1rem 0}
.attention-filters label{display:grid;gap:.35rem;color:var(--text-color-secondary);font-size:.85rem}
.attention-filters select{min-width:145px;padding:.5rem .65rem;border:1px solid var(--surface-border);border-radius:8px;background:var(--surface-card);color:var(--text-color)}
.attention-list{display:grid;gap:.25rem}
.attention-row{display:flex;align-items:flex-start;justify-content:space-between;gap:1rem;padding:1rem 0;border-bottom:1px solid var(--surface-border)}
.attention-main{min-width:0;display:grid;gap:.35rem}
.attention-main p{margin:0;overflow-wrap:anywhere}
.attention-heading{display:flex;align-items:center;flex-wrap:wrap;gap:.55rem}
.attention-pill{border:1px solid var(--surface-border);border-radius:999px;padding:.15rem .55rem;font-size:.75rem}
.severity-critical,.severity-high{color:var(--danger-color,#dc2626)}
.severity-medium{color:var(--warning-color,#d97706)}
.attention-actions{display:flex;gap:.5rem;flex-shrink:0}
.attention-pagination{display:flex;justify-content:center;align-items:center;gap:1rem;padding:1rem}
@media(max-width:640px){.attention-row{display:grid}.attention-actions{justify-self:start}}
</style>
