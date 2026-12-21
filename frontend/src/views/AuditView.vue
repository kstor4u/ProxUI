<script setup lang="ts">
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { api, apiError } from '../services/api'

const { t, locale } = useI18n()
interface AuditEvent {
  id: string
  actorEmail: string
  action: string
  targetType: string
  targetId?: string
  targetLabel?: string
  details?: Record<string, string | number | boolean>
  ipAddress?: string
  createdAt: string
}
interface AuditResponse {
  events: AuditEvent[]
  pagination: { page: number; limit: number; total: number; pages: number }
}

const auth = useAuthStore()
const router = useRouter()
const events = ref<AuditEvent[]>([])
const page = ref(1)
const pages = ref(1)
const total = ref(0)
const loading = ref(false)
const error = ref('')

const actionLabels: Record<string, string> = {
  'auth.login': 'Connexion',
  'auth.logout': 'Déconnexion',
  'user.create': 'Création utilisateur',
  'user.role.update': 'Modification de rôle',
  'user.delete': 'Suppression utilisateur',
  'proxmox.server.create': 'Ajout serveur Proxmox',
  'proxmox.server.delete': 'Suppression serveur Proxmox',
  'proxmox.server.test': 'Test de connexion Proxmox',
  'proxmox.guest.start': 'Démarrage VM / CT',
  'proxmox.guest.shutdown': 'Arrêt VM / CT',
  'proxmox.guest.reboot': 'Redémarrage VM / CT',
  'proxmox.snapshot.create': 'Création snapshot',
  'proxmox.snapshot.delete': 'Suppression snapshot',
  'proxmox.snapshot.rollback': 'Restauration snapshot',
  'proxmox.backup.create': 'Création sauvegarde',
  'proxmox.backup.restore': 'Restauration sauvegarde',
  'his.status.request': 'Sonde de statut HIS',
}

function detailsLabel(event: AuditEvent) {
  if (event.action === 'user.role.update') {
    return `${event.details?.previousRole ?? '?'} → ${event.details?.newRole ?? '?'}`
  }
  if (event.action === 'user.create' || event.action === 'user.delete') return String(event.details?.role ?? '')
  if (event.action === 'proxmox.server.test') {
    return event.details?.result === 'success' ? 'Réussi' : 'Échec'
  }
  if (event.details?.method === 'bootstrap') return 'Initialisation'
  if (event.details?.method === 'password') return 'Mot de passe'
  return ''
}

async function loadEvents(nextPage = 1) {
  loading.value = true
  error.value = ''
  try {
    const { data } = await api.get<AuditResponse>('/audit', { params: { page: nextPage, limit: 50 } })
    events.value = data.events
    page.value = data.pagination.page
    pages.value = Math.max(1, data.pagination.pages)
    total.value = data.pagination.total
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger le journal d’audit.'))
  } finally { loading.value = false }
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-US' : 'fr-FR', { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value))
}

async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}

onMounted(() => loadEvents())
</script>

<template>
  <main class="dashboard">
    <header class="topbar">
      <div>
        <p class="eyebrow">{{ t("PROXOS / ADMINISTRATION") }}</p>
        <h1>{{ t("Journal d’audit") }}</h1>
        <p class="muted">{{ t("Historique des connexions et des opérations sensibles.") }}</p>
      </div>
      <div class="topbar-actions">
        <button class="text-button" type="button" @click="router.push('/')">{{ t("Tableau de bord") }}</button>
        <button class="text-button" type="button" @click="router.push('/users')">{{ t("Utilisateurs") }}</button>
        <LocaleSwitcher /><button class="text-button" type="button" @click="logout">{{ t("Déconnexion") }}</button>
      </div>
    </header>

    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>

    <section class="panel audit-panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t("TRAÇABILITÉ") }}</p><h2>{{ t("Événements enregistrés") }}</h2></div>
        <span class="muted">{{ total }} {{ t('événement(s)') }}</span>
      </div>
      <p v-if="loading" class="muted" role="status">{{ t("Chargement du journal…") }}</p>
      <div v-else-if="events.length" class="audit-list">
        <article v-for="event in events" :key="event.id" class="audit-row">
          <div class="audit-event-main">
            <div class="audit-event-title">
              <strong>{{ t(actionLabels[event.action] ?? event.action) }}</strong>
              <span v-if="detailsLabel(event)" class="audit-detail">{{ t(detailsLabel(event)) }}</span>
            </div>
            <p class="audit-target">{{ event.targetLabel || event.targetId || event.targetType }}</p>
            <small class="muted">{{ t('Par') }} {{ event.actorEmail }}<span v-if="event.ipAddress"> · {{ event.ipAddress }}</span></small>
          </div>
          <time :datetime="event.createdAt">{{ formatDate(event.createdAt) }}</time>
        </article>
      </div>
      <p v-else-if="!loading" class="muted">{{ t("Aucun événement enregistré pour le moment.") }}</p>
      <div class="audit-pagination">
        <button class="text-button" type="button" :disabled="page <= 1 || loading" @click="loadEvents(page - 1)">{{ t("← Précédent") }}</button>
        <span class="muted">{{ t('Page') }} {{ page }} / {{ pages }}</span>
        <button class="text-button" type="button" :disabled="page >= pages || loading" @click="loadEvents(page + 1)">{{ t("Suivant →") }}</button>
      </div>
    </section>
    <p class="footer-note">{{ t("ProxOS · Le journal est consultable par les administrateurs uniquement.") }}</p>
  </main>
</template>
