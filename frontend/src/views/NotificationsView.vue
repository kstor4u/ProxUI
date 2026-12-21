<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { api, apiError } from '../services/api'
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'

interface Preferences {
  configured: boolean
  channel: 'telegram'
  notifyNodeChanges: boolean
  notifyTaskCompletion: boolean
  notifyOperationalEvents: boolean
  maxPerHour: number
}
interface NotificationRecord {
  id: string
  channel: string
  eventType: string
  title: string
  message: string
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'suppressed'
  errorCode?: string | null
  attempts: number
  createdAt: string
  deliveredAt?: string | null
}
interface HistoryResponse { notifications: NotificationRecord[]; pagination: { page: number; limit: number; total: number; pages: number } }

const { t, locale } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const preferences = ref<Preferences | null>(null)
const notifications = ref<NotificationRecord[]>([])
const pagination = ref({ page: 1, limit: 50, total: 0, pages: 0 })
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const success = ref('')

async function loadHistory(page = pagination.value.page) {
  loading.value = true
  error.value = ''
  try {
    const response = await api.get<HistoryResponse>('/notifications?page=' + page + '&limit=50')
    notifications.value = response.data.notifications
    pagination.value = response.data.pagination
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger l’historique des notifications.'))
  } finally { loading.value = false }
}
async function load() {
  loading.value = true
  error.value = ''
  try {
    const [history, prefs] = await Promise.all([
      api.get<HistoryResponse>('/notifications?page=1&limit=50'),
      api.get<{ preferences: Preferences }>('/notifications/preferences'),
    ])
    notifications.value = history.data.notifications
    pagination.value = history.data.pagination
    preferences.value = prefs.data.preferences
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger l’historique des notifications.'))
  } finally { loading.value = false }
}
async function savePreferences() {
  if (!preferences.value?.configured || saving.value) return
  saving.value = true
  error.value = ''
  success.value = ''
  try {
    const response = await api.patch<{ preferences: Preferences }>('/notifications/preferences', {
      notifyNodeChanges: preferences.value.notifyNodeChanges,
      notifyTaskCompletion: preferences.value.notifyTaskCompletion,
      notifyOperationalEvents: preferences.value.notifyOperationalEvents,
      maxPerHour: preferences.value.maxPerHour,
    })
    preferences.value = response.data.preferences
    success.value = t('Préférences enregistrées.')
  } catch (cause) {
    error.value = apiError(cause, t('Impossible d’enregistrer les préférences.'))
  } finally { saving.value = false }
}
function eventTypeLabel(value: string): string {
  const labels: Record<string, string> = {
    node_state: 'État du nœud',
    task_completion: 'Fin de tâche',
    audit_event: 'Opération',
    storage_threshold: 'Seuil de stockage',
  }
  return t(labels[value] ?? value)
}
function deliveryStatusLabel(value: NotificationRecord['status']): string {
  const labels: Record<NotificationRecord['status'], string> = {
    pending: 'En attente',
    sending: 'En cours',
    sent: 'Envoyée',
    failed: 'Échec',
    suppressed: 'Ignorée (limite anti-bruit)',
  }
  return t(labels[value])
}
function errorCodeLabel(value?: string | null): string {
  if (value === 'rate_limit') return t('Limite anti-bruit')
  if (value === 'telegram_delivery_failed') return t('Échec de livraison Telegram')
  return ''
}
function formatDate(value: string): string {
  return new Date(value).toLocaleString(locale.value === 'en' ? 'en-US' : 'fr-FR')
}
async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}
onMounted(load)
</script>

<template>
  <main class="dashboard notifications-view">
    <header class="topbar">
      <div>
        <p class="eyebrow">PROXOS / NOTIFICATIONS</p>
        <h1>{{ t('Historique des notifications') }}</h1>
        <p class="muted">{{ t('Historique consultable des événements envoyés au canal Telegram associé à ton compte.') }}</p>
      </div>
      <div class="topbar-actions">
        <LocaleSwitcher />
        <button class="text-button" type="button" @click="router.push('/')">{{ t('Tableau de bord') }}</button>
        <button class="text-button" type="button" @click="logout">{{ t('Déconnexion') }}</button>
      </div>
    </header>

    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>
    <p v-if="success" class="notice success-notice" role="status">{{ success }}</p>

    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('PRÉFÉRENCES') }}</p><h2>{{ t('Préférences Telegram') }}</h2></div>
        <button class="primary-button" type="button" :disabled="saving || !preferences?.configured" @click="savePreferences">
          {{ t(saving ? 'Enregistrement…' : 'Enregistrer les préférences') }}
        </button>
      </div>
      <p v-if="!preferences?.configured" class="notice">
        <strong>{{ t('Compte Telegram non associé') }}</strong>
        {{ t('Associe ton compte Telegram dans la configuration backend (TELEGRAM_USER_MAP) pour modifier les préférences.') }}
      </p>
      <template v-if="preferences">
        <div class="notification-preferences">
          <label><input v-model="preferences.notifyNodeChanges" type="checkbox" :disabled="!preferences.configured"> {{ t('Notifications des nœuds') }}</label>
          <label><input v-model="preferences.notifyTaskCompletion" type="checkbox" :disabled="!preferences.configured"> {{ t('Notifications de fin de tâches') }}</label>
          <label><input v-model="preferences.notifyOperationalEvents" type="checkbox" :disabled="!preferences.configured"> {{ t('Événements opérationnels Proxmox') }}</label>
          <label class="notification-limit">{{ t('Limite par heure') }}
            <select v-model.number="preferences.maxPerHour" :disabled="!preferences.configured">
              <option v-for="value in [5, 10, 20, 30, 40, 60]" :key="value" :value="value">{{ value }}</option>
            </select>
          </label>
        </div>
        <p class="hint">{{ t('Les alertes de stockage utilisent également cette limite. Les événements supprimés par la limite restent visibles dans l’historique.') }}</p>
      </template>
    </section>

    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('TRAÇABILITÉ') }}</p><h2>{{ t('Historique des notifications') }}</h2></div>
        <span class="muted">{{ pagination.total }} {{ t('événement(s)') }}</span>
      </div>
      <p v-if="loading" class="muted" role="status">{{ t('Chargement…') }}</p>
      <div v-else-if="notifications.length" class="notification-list">
        <article v-for="item in notifications" :key="item.id" class="notification-row">
          <div class="notification-main">
            <div class="notification-heading">
              <strong>{{ t(item.title) }}</strong>
              <span class="role-label">{{ eventTypeLabel(item.eventType) }}</span>
            </div>
            <p class="notification-message">{{ item.message }}</p>
            <small class="muted">{{ formatDate(item.createdAt) }} · {{ item.channel.toUpperCase() }} · {{ t('Tentatives') }}: {{ item.attempts }}</small>
            <small v-if="item.errorCode" class="muted">{{ errorCodeLabel(item.errorCode) }}</small>
          </div>
          <span class="notification-status" :class="'status-' + item.status">{{ deliveryStatusLabel(item.status) }}</span>
        </article>
      </div>
      <p v-else-if="!loading" class="muted">{{ t('Aucune notification enregistrée.') }}</p>
      <div v-if="pagination.pages > 1" class="notification-pagination">
        <button class="text-button" :disabled="pagination.page <= 1 || loading" @click="loadHistory(pagination.page - 1)">{{ t('← Précédent') }}</button>
        <span>{{ t('Page') }} {{ pagination.page }} / {{ pagination.pages }}</span>
        <button class="text-button" :disabled="pagination.page >= pagination.pages || loading" @click="loadHistory(pagination.page + 1)">{{ t('Suivant →') }}</button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.notification-preferences{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:1rem;margin:1rem 0}
.notification-preferences label{display:flex;align-items:center;gap:.6rem}
.notification-preferences input{width:1rem;height:1rem}
.notification-limit select{margin-left:auto;padding:.45rem .6rem;border:1px solid var(--surface-border);border-radius:8px;background:var(--surface-card);color:var(--text-color)}
.notification-list{display:grid;gap:.7rem}
.notification-row{display:flex;align-items:flex-start;justify-content:space-between;gap:1rem;padding:1rem 0;border-bottom:1px solid var(--surface-border)}
.notification-main{min-width:0}
.notification-heading{display:flex;flex-wrap:wrap;align-items:center;gap:.65rem}
.notification-message{white-space:pre-wrap;overflow-wrap:anywhere;margin:.45rem 0}
.notification-status{font-size:.8rem;font-weight:600;white-space:nowrap}
.status-sent{color:var(--success-color,#16a34a)}
.status-failed{color:var(--danger-color,#dc2626)}
.status-suppressed{color:var(--text-color-secondary)}
.notification-pagination{display:flex;justify-content:center;align-items:center;gap:1rem;padding-top:1rem}
@media(max-width:640px){.notification-row{display:grid}.notification-status{justify-self:start}}
</style>
