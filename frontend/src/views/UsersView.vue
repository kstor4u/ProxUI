<script setup lang="ts">
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore, type AuthUser } from '../stores/auth'
import { api, apiError } from '../services/api'

const { t } = useI18n()
interface ManagedUser extends AuthUser { createdAt?: string; deletionPendingAt?: string | null }

const auth = useAuthStore()
const router = useRouter()
const users = ref<ManagedUser[]>([])
const email = ref('')
const password = ref('')
const role = ref<'admin' | 'user'>('user')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const success = ref('')

async function loadUsers() {
  const { data } = await api.get<{ users: ManagedUser[] }>('/users')
  users.value = data.users
}

async function createUser() {
  error.value = ''; success.value = ''; saving.value = true
  try {
    await api.post('/users', { email: email.value, password: password.value, role: role.value })
    email.value = ''; password.value = ''; role.value = 'user'
    success.value = t('Compte utilisateur créé.')
    await loadUsers()
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de créer cet utilisateur.'))
  } finally { saving.value = false }
}

async function changeRole(user: ManagedUser, nextRole: 'admin' | 'user') {
  if (user.role === nextRole) return
  error.value = ''; success.value = ''
  try {
    const { data } = await api.patch<{ user: ManagedUser }>(`/users/${user.id}/role`, { role: nextRole })
    users.value = users.value.map(item => item.id === user.id ? data.user : item)
    success.value = t('Rôle mis à jour.')
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de modifier ce rôle.'))
    await loadUsers()
  }
}

async function deleteUser(user: ManagedUser) {
  if (!window.confirm(t('Supprimer le compte') + ` ${user.email} ?`)) return
  error.value = ''; success.value = ''
  try {
    await api.delete(`/users/${user.id}`)
    users.value = users.value.filter(item => item.id !== user.id)
    success.value = t('Compte supprimé.')
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de supprimer cet utilisateur.'))
    try { await loadUsers() } catch { /* Keep the original deletion error visible. */ }
  }
}

async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}

onMounted(async () => {
  loading.value = true
  try { await loadUsers() }
  catch (cause) { error.value = apiError(cause, t('Impossible de charger les utilisateurs.')) }
  finally { loading.value = false }
})
</script>

<template>
  <main class="dashboard">
    <header class="topbar">
      <div>
        <p class="eyebrow">{{ t("PROXOS / ADMINISTRATION") }}</p>
        <h1>{{ t("Utilisateurs") }}</h1>
        <p class="muted">{{ t("Gère les comptes et les droits d’accès à ProxOS.") }}</p>
      </div>
      <div class="topbar-actions">
        <button class="text-button" type="button" @click="router.push('/')">{{ t("Tableau de bord") }}</button><button class="text-button" type="button" @click="router.push('/audit')">{{ t("Journal d’audit") }}</button>
        <LocaleSwitcher /><button class="text-button" type="button" @click="logout">{{ t("Déconnexion") }}</button>
      </div>
    </header>

    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>
    <p v-if="success" class="notice success-notice" role="status">{{ success }}</p>

    <section class="panel">
      <p class="eyebrow">{{ t("NOUVEAU COMPTE") }}</p>
      <h2>{{ t("Ajouter un utilisateur") }}</h2>
      <form class="user-create-form" @submit.prevent="createUser">
        <label>{{ t("Email") }}<input v-model.trim="email" type="email" required maxlength="254" autocomplete="off" placeholder="utilisateur@exemple.fr">
        </label>
        <label>{{ t("Mot de passe provisoire") }}<input v-model="password" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="12 caractères minimum">
        </label>
        <label>{{ t("Rôle") }}<select v-model="role">
            <option value="user">{{ t("Utilisateur") }}</option>
            <option value="admin">{{ t("Administrateur") }}</option>
          </select>
        </label>
        <button class="primary-button" type="submit" :disabled="saving">{{ t(saving ? 'Création…' : 'Créer le compte') }}</button>
      </form>
      <p class="hint">{{ t("Le mot de passe est haché côté serveur. Communique-le à l’utilisateur par un canal sécurisé.") }}</p>
    </section>

    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t("ACCÈS À L’APPLICATION") }}</p><h2>{{ t("Comptes existants") }}</h2></div>
        <span class="muted">{{ users.length }} {{ t('compte(s)') }}</span>
      </div>
      <p v-if="loading" class="muted" role="status">{{ t("Chargement…") }}</p>
      <div v-else-if="users.length" class="managed-user-list">
        <article v-for="user in users" :key="user.id" class="managed-user-row">
          <div class="managed-user-info">
            <strong>{{ user.email }}</strong>
            <small>{{ user.deletionPendingAt ? t('Suppression en attente — accès bloqué') : t(user.id === auth.user?.id ? 'Ton compte' : 'Compte ProxOS') }}</small>
          </div>
          <select
            v-if="user.id !== auth.user?.id"
            :value="user.role"
            :disabled="Boolean(user.deletionPendingAt)"
            :aria-label="`Rôle de ${user.email}`"
            @change="changeRole(user, ($event.target as HTMLSelectElement).value as 'admin' | 'user')"
          >
            <option value="user">{{ t("Utilisateur") }}</option>
            <option value="admin">{{ t("Administrateur") }}</option>
          </select>
          <span v-else class="current-user-label">{{ t('Ton rôle :') }} {{ t(user.role === 'admin' ? 'Administrateur' : 'Utilisateur') }}</span>
          <button
            v-if="user.id !== auth.user?.id"
            class="danger-button"
            type="button"
            @click="deleteUser(user)"
          >{{ t(user.deletionPendingAt ? 'Réessayer la suppression' : 'Supprimer') }}</button>
          <span v-else class="current-user-label">{{ t("Connecté") }}</span>
        </article>
      </div>
      <p v-else class="muted">{{ t("Aucun utilisateur trouvé.") }}</p>
    </section>
    <p class="footer-note">{{ t("ProxOS · Les rôles sont vérifiés côté serveur à chaque opération privilégiée.") }}</p>
  </main>
</template>
