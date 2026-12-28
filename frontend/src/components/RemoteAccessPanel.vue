<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from '../i18n'
import { api, apiError } from '../services/api'

const { t } = useI18n()
const enabled = ref(false)
const available = ref(false)
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const message = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const response = await api.get<{ enabled: boolean; available: boolean }>('/remote-access')
    enabled.value = response.data.enabled
    available.value = response.data.available
  } catch (reason) {
    error.value = apiError(reason, t('État de l’accès distant indisponible.'))
  } finally {
    loading.value = false
  }
}

async function toggle() {
  if (!available.value || saving.value) return
  saving.value = true
  error.value = ''
  message.value = ''
  try {
    const response = await api.patch<{ enabled: boolean; available: boolean }>('/remote-access', { enabled: !enabled.value })
    enabled.value = response.data.enabled
    message.value = enabled.value
      ? t('Accès distant autorisé. Le proxy HTTPS peut maintenant répondre.')
      : t('Accès distant bloqué. Le proxy HTTPS refuse les nouvelles requêtes.')
  } catch (reason) {
    error.value = apiError(reason, t('Impossible de modifier l’accès distant.'))
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="panel remote-access-panel" aria-labelledby="remote-access-heading">
    <div class="section-heading">
      <div>
        <p class="eyebrow">{{ t('SÉCURITÉ') }}</p>
        <h2 id="remote-access-heading">{{ t('Accès distant ProxUI') }}</h2>
      </div>
      <span class="role-label">{{ enabled ? t('Autorisé') : t('Bloqué') }}</span>
    </div>
    <p class="muted">{{ t('Contrôle l’accès HTTPS via SWAG, sans couper l’accès local au CT ProxUI.') }}</p>
    <p v-if="loading" class="muted">{{ t('Lecture de la configuration…') }}</p>
    <p v-else-if="!available" class="form-error" role="status">{{ t('Passerelle SWAG non configurée. Mets à jour ProxUI avec l’installateur pour activer ce contrôle.') }}</p>
    <button v-else type="button" class="secondary-button" :disabled="saving" @click="toggle">
      {{ saving ? t('Application…') : enabled ? t('Désactiver l’accès extérieur') : t('Activer l’accès extérieur') }}
    </button>
    <p v-if="error" class="form-error" role="alert">{{ error }}</p>
    <p v-else-if="message" class="form-success" role="status">{{ message }}</p>
  </section>
</template>

<style scoped>
.remote-access-panel{margin-bottom:20px}
.form-success{color:var(--success,#22c55e)}
</style>
