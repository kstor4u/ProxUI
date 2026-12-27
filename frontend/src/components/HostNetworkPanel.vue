<script setup lang="ts">
import { useI18n } from '../i18n'
import { onMounted, ref } from 'vue'
import { api, apiError } from '../services/api'
import { hostNetworkAvailabilityMessage, hostNetworkLabel, type HostNetworkStatus } from '../services/host-network'
import WireGuardPreflightPanel from './WireGuardPreflightPanel.vue'

const { t, locale } = useI18n()
const status = ref<HostNetworkStatus | null>(null)
const error = ref('')
const loading = ref(true)
const wifiScan = ref<{ interface: string; accessPoints: Array<{ ssid: string; bssid: string; strength: number; frequency: number; security: 'open' | 'secured' }> } | null>(null)
const scanningInterface = ref('')
const scanError = ref('')
const vpnStatus = ref<{ state: 'connected' | 'connecting' | 'disconnecting' | 'disconnected' | 'unknown'; activeTunnels: number } | null>(null)
const vpnStatusError = ref('')

async function scanWifi(interfaceName: string) {
  scanningInterface.value = interfaceName
  scanError.value = ''
  wifiScan.value = null
  try {
    const response = await api.get<typeof wifiScan.value>('/host-network/wifi/scan', { params: { interface: interfaceName } })
    wifiScan.value = response.data
  } catch (reason) {
    scanError.value = apiError(reason, t('Scan Wi-Fi indisponible.'))
  } finally {
    scanningInterface.value = ''
  }
}

onMounted(async () => {
  try {
    const response = await api.get<HostNetworkStatus>('/host-network/status')
    status.value = response.data
    try {
      const vpnResponse = await api.get<typeof vpnStatus.value>('/host-network/vpn/status')
      vpnStatus.value = vpnResponse.data
    } catch (reason) {
      vpnStatusError.value = apiError(reason, t('État VPN indisponible.'))
    }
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
      <p v-if="status.networkManager?.connectivity === 'portal'" class="muted" role="status">{{ t('NetworkManager signale un portail captif. Ouvre une page web dans ton navigateur pour effectuer toi-même l’authentification ; ProxUI ne contourne pas le portail.') }}</p>
      <section class="vpn-status" aria-live="polite">
        <h3>{{ t('VPN') }}</h3>
        <p v-if="vpnStatus">{{ t('Tunnels actifs') }} : {{ vpnStatus.activeTunnels }} · {{ hostNetworkLabel(vpnStatus.state, locale) }}</p>
        <p v-else-if="vpnStatusError" class="muted" role="status">{{ vpnStatusError }}</p>
      </section>
      <WireGuardPreflightPanel />
      <p v-if="status.partial" class="muted" role="status">{{ t("Certaines interfaces ou adresses n’ont pas pu être lues.") }}</p>
      <div v-if="status.interfaces.length" class="table-wrap">
        <table>
          <thead><tr><th>{{ t("Interface") }}</th><th>{{ t("Type") }}</th><th>{{ t("État") }}</th><th>{{ t("Adresses IP") }}</th><th>{{ t("Wi-Fi") }}</th></tr></thead>
          <tbody>
            <tr v-for="networkInterface in status.interfaces" :key="networkInterface.name">
              <td>{{ networkInterface.name }}</td>
              <td>{{ hostNetworkLabel(networkInterface.kind, locale) }}</td>
              <td>{{ hostNetworkLabel(networkInterface.state, locale) }}</td>
              <td>{{ networkInterface.addresses.join(', ') || '—' }}</td>
              <td><button v-if="networkInterface.kind === 'wifi'" type="button" class="secondary-button" :disabled="Boolean(scanningInterface)" @click="scanWifi(networkInterface.name)">{{ scanningInterface === networkInterface.name ? t('Scan…') : t('Scanner') }}</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="scanError" class="form-error" role="alert">{{ scanError }}</p>
      <section v-if="wifiScan" class="wifi-scan-results" aria-live="polite">
        <h3>{{ t('Réseaux Wi-Fi détectés') }} · {{ wifiScan.interface }}</h3>
        <p v-if="!wifiScan.accessPoints.length" class="muted">{{ t('Aucun point d’accès détecté.') }}</p>
        <ul v-else>
          <li v-for="point in wifiScan.accessPoints" :key="point.bssid">
            <strong>{{ point.ssid }}</strong> · {{ point.bssid }} · {{ point.strength }} % · {{ point.frequency }} MHz · {{ point.security === 'open' ? t('Ouvert') : t('Sécurisé') }}
          </li>
        </ul>
      </section>
      <p v-else-if="!status.interfaces.length" class="muted">{{ t("Aucune interface gérée par NetworkManager.") }}</p>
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
.wifi-scan-results,.vpn-status{margin-top:16px}
.wifi-scan-results ul{padding-left:20px}
.wifi-scan-results li{padding:5px 0}
</style>
