<script setup lang="ts">
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { api, apiError } from '../services/api'
import ProxmoxMutationReconciliation from '../components/ProxmoxMutationReconciliation.vue'

const { t, locale } = useI18n()
interface Server { id: string; name: string }
interface Storage { storage: string; type?: string; content?: string; active?: number; enabled?: number; used?: number; total?: number; avail?: number }
interface NetworkInterface { iface: string; type?: string; active?: boolean | number; bridge_ports?: string; address?: string; netmask?: string; gateway?: string; cidr?: string; vlan_raw_device?: string }
interface NodeInventory { node: string; status: string; storage: Storage[]; network: NetworkInterface[]; storageError?: string; networkError?: string }
interface InfrastructureResponse { server: Server; nodes: NodeInventory[]; partial: boolean; fetchedAt: string; readOnly: boolean }

const auth = useAuthStore()
const router = useRouter()
const servers = ref<Server[]>([])
const selectedServer = ref('')
const inventory = ref<InfrastructureResponse | null>(null)
const loading = ref(false)
const error = ref('')
const fetchedAt = ref('')

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value === 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  return (value / Math.pow(1024, index)).toFixed(index === 0 ? 0 : 1) + ' ' + units[index]
}
async function loadServers() {
  const response = await api.get<{ servers: Server[] }>('/proxmox/servers')
  servers.value = response.data.servers
  if (!selectedServer.value && servers.value.length) selectedServer.value = servers.value[0].id
}
async function loadInventory() {
  if (!selectedServer.value || loading.value) return
  loading.value = true
  error.value = ''
  inventory.value = null
  try {
    const response = await api.get<InfrastructureResponse>('/proxmox/servers/' + selectedServer.value + '/infrastructure')
    inventory.value = response.data
    fetchedAt.value = response.data.fetchedAt
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger l’inventaire stockage et réseau.'))
  } finally { loading.value = false }
}
async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}
onMounted(async () => {
  try { await loadServers(); await loadInventory() }
  catch (cause) { error.value = apiError(cause, t('Impossible de charger les serveurs Proxmox.')) }
})
</script>

<template>
  <main class="dashboard infrastructure-view">
    <header class="topbar">
      <div>
        <p class="eyebrow">{{ t("PROXOS / INFRASTRUCTURE") }}</p>
        <h1>{{ t("Stockage & réseau") }}</h1>
        <p class="muted">{{ t("Inventaire des stockages et des interfaces réseau Proxmox, sans modification de configuration.") }}</p>
      </div>
      <div class="topbar-actions">
        <button class="text-button" type="button" @click="router.push('/')">{{ t("Tableau de bord") }}</button>
        <button v-if="auth.user?.role === 'admin'" class="text-button" type="button" @click="router.push('/his')">{{ t("HIS") }}</button>
        <LocaleSwitcher /><button class="text-button" type="button" @click="logout">{{ t("Déconnexion") }}</button>
      </div>
    </header>
    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t("SERVEUR") }}</p><h2>{{ t("Inventaire infrastructure") }}</h2></div>
        <button class="text-button" type="button" :disabled="loading || !selectedServer" @click="loadInventory">{{ t("Actualiser") }}</button>
      </div>
      <label class="infrastructure-server">{{ t("Serveur Proxmox") }}<select v-model="selectedServer" @change="loadInventory">
          <option value="" disabled>{{ t("Choisir un serveur") }}</option>
          <option v-for="server in servers" :key="server.id" :value="server.id">{{ server.name }}</option>
        </select>
      </label>
      <p v-if="loading" class="muted" role="status">{{ t("Lecture de l’inventaire…") }}</p>
      <p v-else-if="error" class="form-error" role="alert">{{ error }}</p>
      <template v-else-if="inventory">
        <p v-if="inventory.partial" class="notice" role="status">{{ t("Inventaire partiel : certaines données n’ont pas pu être lues.") }}</p>
        <p class="muted">{{ t('Dernière lecture :') }} {{ new Date(fetchedAt).toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR') }} · {{ t('Lecture seule') }}</p>
        <article v-for="node in inventory.nodes" :key="node.node" class="infrastructure-node">
          <div class="section-heading"><h3>{{ node.node }}</h3><span class="role-label">{{ t(node.status) }}</span></div>
          <div class="infrastructure-columns">
            <section>
              <h4>{{ t("Stockages") }}</h4>
              <p v-if="node.storageError" class="form-error">{{ node.storageError }}</p>
              <div v-else-if="node.storage.length" class="infrastructure-table-wrap">
                <table>
                  <thead><tr><th>{{ t("Stockage") }}</th><th>{{ t("Type") }}</th><th>{{ t("Contenu") }}</th><th>{{ t("Utilisé") }}</th><th>{{ t("Disponible") }}</th><th>{{ t("État") }}</th></tr></thead>
                  <tbody>
                    <tr v-for="storage in node.storage" :key="storage.storage">
                      <td>{{ storage.storage }}</td><td>{{ storage.type || '—' }}</td><td>{{ storage.content || '—' }}</td>
                      <td>{{ storage.used != null ? formatBytes(storage.used) : '—' }} / {{ storage.total != null ? formatBytes(storage.total) : '—' }}</td>
                      <td>{{ storage.avail != null ? formatBytes(storage.avail) : '—' }}</td>
                      <td>{{ t(storage.active === 1 && storage.enabled === 1 ? 'Actif' : 'Inactif / désactivé') }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p v-else class="muted">{{ t("Aucun stockage retourné pour ce nœud.") }}</p>
            </section>
            <section>
              <h4>{{ t("Interfaces réseau") }}</h4>
              <p v-if="node.networkError" class="form-error">{{ node.networkError }}</p>
              <div v-else-if="node.network.length" class="infrastructure-table-wrap">
                <table>
                  <thead><tr><th>{{ t("Interface") }}</th><th>{{ t("Type") }}</th><th>{{ t("Actif") }}</th><th>{{ t("Adresse") }}</th><th>{{ t("Passerelle") }}</th><th>{{ t("Ports bridge") }}</th></tr></thead>
                  <tbody>
                    <tr v-for="network in node.network" :key="network.iface">
                      <td>{{ network.iface }}</td><td>{{ network.type || '—' }}</td>
                      <td>{{ t(network.active === true || network.active === 1 ? 'Oui' : 'Non') }}</td>
                      <td>{{ network.cidr || [network.address, network.netmask].filter(Boolean).join(' / ') || '—' }}</td>
                      <td>{{ network.gateway || '—' }}</td><td>{{ network.bridge_ports || network.vlan_raw_device || '—' }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p v-else class="muted">{{ t("Aucune interface retournée pour ce nœud.") }}</p>
            </section>
          </div>
        </article>
      </template>
      <p v-else-if="!servers.length" class="muted">Aucun serveur Proxmox enregistré.</p>
    </section>
    <ProxmoxMutationReconciliation v-if="auth.user?.role === 'admin' && selectedServer" :server-id="selectedServer" />
    <p class="footer-note">ProxOS · Les modifications de réseau hôte et de configuration des stockages ne sont pas proposées dans cette vue.</p>
  </main>
</template>

<style scoped>
.infrastructure-server{display:grid;gap:.45rem;max-width:420px;color:var(--text-color-secondary);font-size:.9rem}
.infrastructure-server select{padding:.65rem .75rem;border:1px solid var(--surface-border);border-radius:8px;background:var(--surface-card);color:var(--text-color)}
.infrastructure-node{margin-top:1.25rem;padding:1rem;border:1px solid var(--surface-border);border-radius:12px}
.infrastructure-node h3{margin:.25rem 0}
.infrastructure-columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:1.25rem}
.infrastructure-columns h4{margin:.5rem 0}
.infrastructure-table-wrap{overflow-x:auto}
.infrastructure-table-wrap table{width:100%;border-collapse:collapse;text-align:left}
.infrastructure-table-wrap th,.infrastructure-table-wrap td{padding:.65rem;border-bottom:1px solid var(--surface-border);white-space:nowrap;font-size:.82rem}
.infrastructure-table-wrap th{color:var(--text-color-secondary);font-weight:600}
</style>
