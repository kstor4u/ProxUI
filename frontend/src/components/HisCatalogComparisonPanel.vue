<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api, apiError } from '../services/api'
import { useI18n } from '../i18n'

const { t } = useI18n()
type ServiceStatus = 'matched' | 'missing-in-proxui' | 'untrusted' | 'rejected' | 'guest-type-mismatch' | 'dependency-mismatch'
type ServiceComparison = {
  serviceId: string
  serviceName: string
  status: ServiceStatus
  expectedGuestTypes: string[]
  hisDependencies?: string[]
  catalogVersions: Array<{ version: string; trustState: string; sourceKind: string; guestTypes?: string[]; dependencies?: string[] }>
  executionAvailable: false
}
type Comparison = {
  generatedAt: string
  services: ServiceComparison[]
  proxuiOnly: Array<{ appId: string; version: string; trustState: string; sourceKind: string; executionAvailable: false }>
  summary: { matched: number; missingInProxui: number; untrusted: number; incompatible: number; proxuiOnly: number }
  executionAvailable: false
}
const comparison = ref<Comparison | null>(null)
const loading = ref(false)
const error = ref('')
async function load() {
  loading.value = true
  error.value = ''
  try {
    const response = await api.get<Comparison>('/his/catalog/compare')
    comparison.value = response.data
  } catch (cause) {
    error.value = apiError(cause, t('Comparaison des catalogues indisponible.'))
  } finally { loading.value = false }
}
function statusLabel(status: ServiceStatus) {
  const labels: Record<ServiceStatus, string> = {
    matched: t('Concordant'), 'missing-in-proxui': t('Absent du catalogue ProxUI'),
    untrusted: t('Non approuvé'), rejected: t('Rejeté'),
    'guest-type-mismatch': t('Type de machine incompatible'),
    'dependency-mismatch': t('Dépendances différentes'),
  }
  return labels[status]
}
onMounted(load)
</script>

<template>
  <section class="panel his-catalog-comparison">
    <div class="section-heading">
      <div><p class="eyebrow">{{ t('CATALOGUES HIS / PROXUI') }}</p><h2>{{ t('Comparaison des services') }}</h2></div>
      <button class="text-button" type="button" :disabled="loading" @click="load">{{ t(loading ? 'Comparaison…' : 'Actualiser') }}</button>
    </div>
    <p class="muted">{{ t('Comparaison en lecture seule des identifiants, types de machines, dépendances et états de confiance. Aucun service n’est installé ni modifié.') }}</p>
    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>
    <template v-if="comparison">
      <div class="comparison-summary">
        <span>{{ t('Concordants') }} <strong>{{ comparison.summary.matched }}</strong></span>
        <span>{{ t('Manquants') }} <strong>{{ comparison.summary.missingInProxui }}</strong></span>
        <span>{{ t('Non approuvés') }} <strong>{{ comparison.summary.untrusted }}</strong></span>
        <span>{{ t('Incompatibles') }} <strong>{{ comparison.summary.incompatible }}</strong></span>
        <span>{{ t('ProxUI uniquement') }} <strong>{{ comparison.summary.proxuiOnly }}</strong></span>
      </div>
      <div class="comparison-list">
        <article v-for="service in comparison.services" :key="service.serviceId" class="comparison-row">
          <div>
            <strong>{{ service.serviceName }} <small class="muted">({{ service.serviceId }})</small></strong>
            <small>{{ statusLabel(service.status) }}</small>
            <small class="muted">{{ t('Types attendus') }}: {{ service.expectedGuestTypes.join(', ') || t('non applicable') }}</small>
            <small v-for="entry in service.catalogVersions" :key="entry.version + ':' + entry.sourceKind" class="muted">
              {{ entry.version }} · {{ entry.trustState }} · {{ entry.sourceKind }}
            </small>
          </div>
        </article>
      </div>
      <div v-if="comparison.proxuiOnly.length" class="comparison-only">
        <strong>{{ t('Applications ProxUI sans service HIS correspondant') }}</strong>
        <ul><li v-for="entry in comparison.proxuiOnly" :key="entry.appId + ':' + entry.version">{{ entry.appId }} · {{ entry.version }} · {{ entry.trustState }}</li></ul>
      </div>
      <p class="muted">{{ t('Généré le') }} {{ new Date(comparison.generatedAt).toLocaleString() }} · {{ t('Exécution disponible') }}: {{ comparison.executionAvailable ? t('oui') : t('non') }}</p>
    </template>
    <p v-else-if="!loading && !error" class="muted">{{ t('Aucune comparaison disponible.') }}</p>
  </section>
</template>

<style scoped>
.comparison-summary{display:flex;flex-wrap:wrap;gap:.75rem;margin:1rem 0}
.comparison-summary span{display:flex;gap:.4rem;padding:.45rem .65rem;border:1px solid var(--surface-border);border-radius:.5rem}
.comparison-list{display:grid;gap:.5rem}
.comparison-row{padding:.75rem 0;border-bottom:1px solid var(--surface-border)}
.comparison-row>div{display:grid;gap:.25rem}
.comparison-only{margin-top:1rem}
</style>
