<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { apiError } from '../services/api'
import {
  createApplicationSecret,
  listApplicationSecrets,
  revokeApplicationSecret,
  type ApplicationSecretMetadata,
} from '../services/applicationSecrets'
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'

const { t } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const secrets = ref<ApplicationSecretMetadata[]>([])
const name = ref('')
const value = ref('')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const notice = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try { secrets.value = await listApplicationSecrets() }
  catch (cause) { error.value = apiError(cause, t('Impossible de charger les références de secrets.')) }
  finally { loading.value = false }
}

async function create() {
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    await createApplicationSecret(name.value, value.value)
    name.value = ''
    value.value = ''
    notice.value = t('Secret chiffré et référence créée. La valeur ne sera plus affichée.')
    await load()
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de créer le secret.'))
  } finally { saving.value = false }
}

async function revoke(secret: ApplicationSecretMetadata) {
  if (!window.confirm(t('Révoquer cette référence ? Les futurs accès seront refusés.'))) return
  error.value = ''
  notice.value = ''
  try {
    await revokeApplicationSecret(secret.secretRef)
    notice.value = t('Référence révoquée.')
    await load()
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de révoquer cette référence.'))
  }
}

async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}
onMounted(load)
</script>

<template>
  <main class="dashboard secrets-view">
    <header class="topbar">
      <div>
        <p class="eyebrow">PROXOS / V0.9</p>
        <h1>{{ t('Références de secrets') }}</h1>
        <p class="muted">{{ t('Les valeurs sont chiffrées côté serveur. Seuls les identifiants et libellés sont consultables.') }}</p>
      </div>
      <div class="topbar-actions">
        <LocaleSwitcher />
        <button class="text-button" type="button" @click="router.push('/catalog')">{{ t('Catalogue') }}</button>
        <button class="text-button" type="button" @click="router.push('/')">{{ t('Tableau de bord') }}</button>
        <button class="text-button" type="button" @click="logout">{{ t('Déconnexion') }}</button>
      </div>
    </header>

    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('GESTION') }}</p><h2>{{ t('Créer une référence') }}</h2></div>
      </div>
      <form class="secret-form" @submit.prevent="create">
        <label>{{ t('Nom') }}
          <input v-model="name" required minlength="1" maxlength="96" autocomplete="off" />
        </label>
        <label>{{ t('Valeur secrète') }}
          <input v-model="value" required type="password" maxlength="16384" autocomplete="new-password" />
        </label>
        <button class="primary-button" type="submit" :disabled="saving || !name.trim() || !value">{{ t(saving ? 'Chiffrement…' : 'Chiffrer et créer') }}</button>
      </form>
      <p class="hint">{{ t('La valeur n’est jamais renvoyée par l’API, affichée dans les listes ni ajoutée aux journaux. Elle ne peut pas être récupérée depuis cette interface.') }}</p>
    </section>

    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('RÉFÉRENCES ACTIVES') }}</p><h2>{{ secrets.length }}</h2></div>
        <button class="text-button" type="button" :disabled="loading" @click="load">{{ t(loading ? 'Chargement…' : 'Actualiser') }}</button>
      </div>
      <p v-if="loading" class="muted" role="status">{{ t('Chargement…') }}</p>
      <div v-else-if="secrets.length" class="secret-list">
        <article v-for="secret in secrets" :key="secret.secretRef" class="secret-row">
          <div>
            <strong>{{ secret.name }}</strong>
            <p class="muted">{{ secret.secretRef }}</p>
          </div>
          <button class="text-button danger-action" type="button" @click="revoke(secret)">{{ t('Révoquer') }}</button>
        </article>
      </div>
      <p v-else class="muted">{{ t('Aucune référence active.') }}</p>
    </section>
  </main>
</template>

<style scoped>
.secret-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));align-items:end;gap:1rem}
.secret-form label{display:grid;gap:.4rem;color:var(--text-color-secondary);font-size:.85rem}
.secret-form input{width:100%;padding:.65rem .75rem;border:1px solid var(--surface-border);border-radius:8px;background:var(--surface-card);color:var(--text-color)}
.secret-list{display:grid}
.secret-row{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:.8rem 0;border-bottom:1px solid var(--surface-border)}
.secret-row p{margin:.25rem 0 0;font-size:.8rem;overflow-wrap:anywhere}
.danger-action{color:var(--danger-color,#dc2626)}
</style>
