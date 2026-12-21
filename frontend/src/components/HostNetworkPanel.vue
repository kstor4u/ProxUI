<script setup lang="ts">
import { useI18n } from '../i18n'
import { onMounted, ref } from 'vue'
import { api, apiError } from '../services/api'
import { hostNetworkAvailabilityMessage, hostNetworkLabel, type HostNetworkStatus } from '../services/host-network'

const { t, locale } = useI18n()
const status = ref<HostNetworkStatus | null>(null)
const error = ref('')
const loading = ref(true)

onMounted(async () => {
  try {
    const response = await api.get<HostNetworkStatus>('/host-network/status')
    status.value = response.data
  } catch (reason) {
    error.value = apiError(reason, t('État réseau hôte indisponible.'))
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <section class="panel host-network-panel" aria-labelledby="host-network-heading">
    <div class="section-heading">
      <div>
        <p class="eyebrow">{{ t("HÔTE PROXOS") }}</p>
        <h2 id="host-network-heading">{{ t("État réseau (lecture seule)") }}</h2>
      </div>
      <span v-if="status?.available" class="role-label">{{ hostNetworkLabel(status.networkManager?.connectivity ?? 'unknown', locale) }}</span>
    </div>
    <p v-if="loading" class="muted">{{ t("Lecture de l’état réseau…") }}</p>
    <p v-else-if="error" class="form-error" role="status">{{ error }}</p>
    <template v-else-if="status?.available">
      <p class="muted">NetworkManager {{ status.networkManager?.version ?? t('version inconnue') }} · {{ hostNetworkLabel(status.networkManager?.state ?? 'unknown', locale) }}</p>
      <p v-if="status.partial" class="muted" role="status">{{ t("Certaines interfaces ou adresses n’ont pas pu être lues.") }}</p>
      <div v-if="status.interfaces.length" class="table-wrap">
        <table>
          <thead><tr><th>{{ t("Interface") }}</th><th>{{ t("Type") }}</th><th>{{ t("État") }}</th><th>{{ t("Adresses IP") }}</th></tr></thead>
          <tbody>
            <tr v-for="networkInterface in status.interfaces" :key="networkInterface.name">
              <td>{{ networkInterface.name }}</td>
              <td>{{ hostNetworkLabel(networkInterface.kind, locale) }}</td>
              <td>{{ hostNetworkLabel(networkInterface.state, locale) }}</td>
              <td>{{ networkInterface.addresses.join(', ') || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="muted">{{ t("Aucune interface gérée par NetworkManager.") }}</p>
    </template>
    <p v-else class="muted" role="status">{{ hostNetworkAvailabilityMessage(status?.reason, locale) }}</p>
  </section>
</template>

<style scoped>
.table-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;text-align:left}
th,td{padding:10px 12px;border-bottom:1px solid #263449;white-space:nowrap}
th{color:#94a3b8;font-size:.8rem;font-weight:600}
td{color:#e2e8f0;font-size:.9rem}
</style>
