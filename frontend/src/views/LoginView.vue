<script setup lang="ts">
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { apiError } from '../services/api'

const { t } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const email = ref('')
const password = ref('')
const loading = ref(false)
const checkingSetup = ref(true)
const error = ref('')

const setupRequired = computed(() => auth.setupStatus?.setupRequired === true)
const canBootstrap = computed(() => setupRequired.value && auth.setupStatus?.bootstrapEnabled === true)
const setupUnavailable = computed(() => setupRequired.value && auth.setupStatus?.bootstrapEnabled === false)

onMounted(async () => {
  try {
    await auth.loadSetupStatus()
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de vérifier l’état de cette installation.'))
  } finally {
    checkingSetup.value = false
  }
})

async function submit() {
  if (!auth.setupStatus || setupUnavailable.value) return
  error.value = ''
  loading.value = true
  try {
    if (canBootstrap.value) await auth.bootstrap(email.value, password.value)
    else await auth.login(email.value, password.value)
    await router.replace('/')
  } catch (cause) {
    error.value = apiError(cause, t('Une erreur est survenue. Vérifie la configuration du serveur.'))
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <main class="auth-page">
    <section class="auth-card">
      <div class="brand-mark">P</div><LocaleSwitcher />
      <p class="eyebrow">{{ t("PROXOS / CONSOLE PRIVÉE") }}</p>
      <h1>{{ t(canBootstrap ? 'Créer l’administrateur' : 'Bon retour.') }}</h1>
      <p class="muted">
        {{ t(canBootstrap ? 'Initialise le premier compte de cette installation.' : 'Connecte-toi pour gérer ton infrastructure.') }}
      </p>

      <p v-if="checkingSetup" class="hint" role="status">{{ t("Vérification de l’installation…") }}</p>
      <p v-else-if="setupUnavailable" class="form-error" role="alert">{{ t("Aucun compte n’existe encore, mais l’initialisation est désactivée. Active BOOTSTRAP_ADMIN_ENABLED côté backend pour créer le premier administrateur.") }}</p>
      <form v-else-if="auth.setupStatus" class="auth-form" @submit.prevent="submit">
        <label for="email">{{ t("Adresse email") }}</label>
        <input id="email" v-model.trim="email" type="email" autocomplete="username" required maxlength="254" placeholder="admin@exemple.fr">

        <label for="password">{{ t("Mot de passe") }}</label>
        <input
          id="password"
          v-model="password"
          type="password"
          :autocomplete="canBootstrap ? 'new-password' : 'current-password'"
          required
          minlength="12"
          maxlength="128"
          placeholder="12 caractères minimum"
        >

        <p v-if="error" class="form-error" role="alert">{{ error }}</p>
        <button class="primary-button full-width" type="submit" :disabled="loading">
          {{ t(loading ? 'Patiente…' : canBootstrap ? 'Créer le compte' : 'Se connecter') }}
        </button>
      </form>
      <p v-else-if="error" class="form-error" role="alert">{{ error }}</p>
      <p v-if="canBootstrap" class="hint">{{ t("Cette initialisation est disponible uniquement avant la création du premier compte. Désactive BOOTSTRAP_ADMIN_ENABLED après la création.") }}</p>
    </section>
  </main>
</template>
