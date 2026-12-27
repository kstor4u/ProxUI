<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api, apiError } from '../services/api'
import { useAuthStore } from '../stores/auth'
import { useI18n } from '../i18n'

const { t } = useI18n()
const auth = useAuthStore()
type SourceKind = 'his-manifest' | 'github-release' | 'oci-registry' | 'apt-package' | 'service-probe'
type Policy = { serviceId: string; sourceKind: SourceKind; sourceId: string; enabled: boolean; maxAgeSeconds: number }
type Observation = { serviceId: string; sourceKind: SourceKind; sourceId: string; status: 'ok' | 'source_error' | 'unsupported'; value?: string | null; observedAt: string; maxAgeSeconds: number; freshness: 'fresh' | 'stale'; errorCode?: string | null; evidenceDigest?: string | null }
const policies = ref<Policy[]>([])
const observations = ref<Observation[]>([])
const loading = ref(false)
const saving = ref(false)
const syncing = ref<Record<string, boolean>>({})
const error = ref('')
const notice = ref('')
const serviceId = ref('')
const sourceKind = ref<SourceKind>('github-release')
const sourceId = ref('')
const maxAgeSeconds = ref(86400)
const enabled = ref(false)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const response = await api.get<{ policies: Policy[]; observations: Observation[] }>('/his/version-sources')
    policies.value = response.data.policies
    observations.value = response.data.observations
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger les sources de versions.'))
  } finally { loading.value = false }
}

async function save() {
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    await api.post('/his/version-sources', { serviceId: serviceId.value, sourceKind: sourceKind.value, sourceId: sourceId.value, maxAgeSeconds: maxAgeSeconds.value, enabled: enabled.value })
    notice.value = t('Politique de source enregistrée.')
    await load()
  } catch (cause) {
    error.value = apiError(cause, t('La source est refusée par la liste autorisée du serveur.'))
  } finally { saving.value = false }
}

async function synchronize(policy: Policy) {
  const key = policy.serviceId + ':' + policy.sourceKind + ':' + policy.sourceId
  syncing.value[key] = true
  error.value = ''
  notice.value = ''
  try {
    const response = await api.post<{ freshness: string }>('/his/version-sources/' + encodeURIComponent(policy.serviceId) + '/sync', {
      sourceKind: policy.sourceKind, sourceId: policy.sourceId,
    })
    notice.value = t(response.data.freshness === 'fresh' ? 'Observation mise à jour.' : 'La source a répondu avec une erreur.')
    await load()
  } catch (cause) {
    const message = apiError(cause, t('Synchronisation impossible. La dernière observation est conservée.'))
    await load()
    error.value = message
  } finally { syncing.value[key] = false }
}

function observationFor(policy: Policy) {
  return observations.value.find((item) => item.serviceId === policy.serviceId && item.sourceKind === policy.sourceKind && item.sourceId === policy.sourceId)
}

function ageOf(observedAt: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(observedAt).getTime()) / 60000))
  if (minutes < 60) return minutes + ' min'
  if (minutes < 2880) return Math.floor(minutes / 60) + ' h'
  return Math.floor(minutes / 1440) + ' d'
}

onMounted(load)
</script>

<template>
  <section class="panel version-source-panel">
    <div class="section-heading">
      <div><p class="eyebrow">{{ t('SOURCES DE VERSIONS') }}</p><h2>{{ t('Suivi des versions externes') }}</h2></div>
      <button class="text-button" type="button" :disabled="loading" @click="load">{{ t(loading ? 'Chargement…' : 'Actualiser') }}</button>
    </div>
    <p class="muted">{{ t('Les sources sont strictement limitées à la liste autorisée du serveur. La collecte est en lecture seule et ne déclenche aucune mise à jour.') }}</p>
    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <form v-if="auth.user?.role === 'admin'" class="version-source-form" @submit.prevent="save">
      <label>{{ t('Service') }}<input v-model.trim="serviceId" required maxlength="64" pattern="[a-z0-9][a-z0-9-]*" /></label>
      <label>{{ t('Type de source') }}
        <select v-model="sourceKind">
          <option value="github-release">GitHub Releases</option>
          <option value="oci-registry">OCI registry</option>
          <option value="apt-package">APT (policy only)</option>
          <option value="service-probe">Sonde locale (policy only)</option>
          <option value="his-manifest">Manifest HIS (policy only)</option>
        </select>
      </label>
      <label>{{ t('Identifiant exact autorisé') }}<input v-model.trim="sourceId" required maxlength="200" /></label>
      <label>{{ t('Fraîcheur maximale (secondes)') }}<input v-model.number="maxAgeSeconds" type="number" min="300" max="2592000" step="1" required /></label>
      <label class="version-source-enabled"><input v-model="enabled" type="checkbox"  :disabled="sourceKind !== 'github-release' && sourceKind !== 'oci-registry'" /> {{ t('Activer la synchronisation') }}</label>
      <button class="primary-button" type="submit" :disabled="saving">{{ t(saving ? 'Enregistrement…' : 'Enregistrer la politique') }}</button>
    </form>
    <div v-if="policies.length" class="version-source-list">
      <article v-for="policy in policies" :key="policy.serviceId + ':' + policy.sourceKind + ':' + policy.sourceId" class="version-source-row">
        <div>
          <strong>{{ policy.serviceId }} · {{ policy.sourceId }}</strong>
          <small class="muted">{{ policy.sourceKind }} · {{ policy.enabled ? t('Synchronisation activée') : t('Désactivée') }} · {{ policy.maxAgeSeconds }} s</small>
          <small v-if="observationFor(policy)" class="muted">
            {{ observationFor(policy)?.value ?? t('Aucune version connue') }} · {{ t(observationFor(policy)?.freshness ?? 'unknown') }} · {{ new Date(observationFor(policy)!.observedAt).toLocaleString() }}
            <span v-if="observationFor(policy)?.status === 'source_error'"> · {{ t('Erreur de source') }} ({{ observationFor(policy)?.errorCode }})</span>
          </small>
          <small v-else class="muted">{{ t('Aucune observation enregistrée.') }}</small>
          <small v-if="observationFor(policy)" class="muted">
            {{ t('Âge') }} : {{ ageOf(observationFor(policy)!.observedAt) }} · {{ t('Source') }} : {{ policy.sourceKind }} {{ policy.sourceId }}
            <span v-if="observationFor(policy)?.evidenceDigest"> · {{ t('Preuve') }} {{ observationFor(policy)!.evidenceDigest!.slice(0, 12) }}</span>
          </small>
          <small class="muted">{{ t('Comparaison SemVer ; aucune conclusion si la preuve est périmée ou absente.') }}</small>
        </div>
        <button v-if="auth.user?.role === 'admin' && policy.enabled && (policy.sourceKind === 'github-release' || policy.sourceKind === 'oci-registry')" class="text-button" type="button" :disabled="syncing[policy.serviceId + ':' + policy.sourceKind + ':' + policy.sourceId]" @click="synchronize(policy)">
          {{ t(syncing[policy.serviceId + ':' + policy.sourceKind + ':' + policy.sourceId] ? 'Synchronisation…' : 'Synchroniser') }}
        </button>
      </article>
    </div>
    <p v-else class="muted">{{ t('Aucune politique de source configurée.') }}</p>
  </section>
</template>

<style scoped>
.version-source-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:.75rem;align-items:end;margin:1rem 0}
.version-source-form label{display:grid;gap:.35rem}
.version-source-form input,.version-source-form select{min-width:0;width:100%;padding:.6rem;border:1px solid var(--surface-border);border-radius:.5rem;background:var(--surface-ground);color:var(--text-color)}
.version-source-form .version-source-enabled{display:flex;align-items:center;gap:.5rem}
.version-source-form .version-source-enabled input{width:auto}
.version-source-list{display:grid;gap:.5rem}
.version-source-row{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.75rem 0;border-bottom:1px solid var(--surface-border)}
.version-source-row>div{display:grid;gap:.25rem;min-width:0}
.version-source-row small{overflow-wrap:anywhere}
</style>
