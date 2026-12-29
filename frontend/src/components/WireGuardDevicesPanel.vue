<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from '../i18n'
import { api, apiError } from '../services/api'
import { confirmAction } from '../services/confirm'

type Profile = 'lan' | 'backup' | 'internet' | 'tor'
interface Device { name: string; profile: Profile; address: string; exit: string }
const { t } = useI18n()
const devices = ref<Device[]>([])
const loading = ref(true)
const saving = ref(false)
const revoking = ref('')
const downloading = ref('')
const qrLoading = ref('')
const qrName = ref('')
const qrUrl = ref('')
const error = ref('')
const message = ref('')
const createdConfig = ref('')
const createdName = ref('')
const form = ref({ name: '', profile: 'lan' as Profile })

async function load() {
  loading.value = true
  error.value = ''
  try {
    const response = await api.get<{ devices: Device[] }>('/wireguard/devices')
    devices.value = response.data.devices
  } catch (reason) {
    error.value = apiError(reason, t('Gestionnaire WireGuard indisponible. Vérifie que le CT VPN est configuré et démarré.'))
  } finally {
    loading.value = false
  }
}

async function createDevice() {
  if (saving.value) return
  const accepted = await confirmAction({
    title: t('Créer un accès VPN pour cet appareil ?'),
    message: t('ProxUI va générer une clé privée WireGuard et une configuration VPN pour cet appareil. Le profil choisi détermine les réseaux et services accessibles. Télécharge la configuration et conserve-la uniquement sur l’appareil concerné.'),
    confirmLabel: t('Créer l’accès VPN'),
    danger: form.value.profile === 'lan',
  })
  if (!accepted) return
  saving.value = true
  hideQr()
  error.value = ''
  message.value = ''
  createdConfig.value = ''
  createdName.value = ''
  try {
    const response = await api.post<{ name: string; config: string }>('/wireguard/devices', form.value, { timeout: 45_000 })
    createdName.value = response.data.name
    createdConfig.value = response.data.config
    form.value.name = ''
    message.value = t('Appareil créé. Télécharge immédiatement son fichier de configuration.')
    await load()
  } catch (reason) {
    error.value = apiError(reason, t('Impossible de créer cet appareil WireGuard.'))
  } finally {
    saving.value = false
  }
}

async function exportConfig(device: Device) {
  if (downloading.value) return
  clearCreatedConfig()
  hideQr()
  downloading.value = device.name
  error.value = ''
  try {
    const response = await api.get<{ config: string }>('/wireguard/devices/' + encodeURIComponent(device.name) + '/config')
    const blob = new Blob([response.data.config], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = device.name + '.conf'
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (reason) {
    error.value = apiError(reason, t('Impossible d’exporter cette configuration WireGuard.'))
  } finally {
    downloading.value = ''
  }
}

async function showQr(device: Device) {
  clearCreatedConfig()
  hideQr()
  qrLoading.value = device.name
  error.value = ''
  try {
    const response = await api.get<Blob>('/wireguard/devices/' + encodeURIComponent(device.name) + '/qr', { responseType: 'blob' })
    if (qrUrl.value) URL.revokeObjectURL(qrUrl.value)
    qrUrl.value = URL.createObjectURL(response.data)
    qrName.value = device.name
  } catch (reason) {
    error.value = apiError(reason, t('Impossible de générer le QR code WireGuard.'))
  } finally {
    qrLoading.value = ''
  }
}

function hideQr() {
  if (qrUrl.value) URL.revokeObjectURL(qrUrl.value)
  qrUrl.value = ''
  qrName.value = ''
}

onBeforeUnmount(() => {
  hideQr()
  clearCreatedConfig()
})

function clearCreatedConfig() {
  createdConfig.value = ''
  createdName.value = ''
}

function downloadConfig() {
  if (!createdConfig.value || !createdName.value) return
  const blob = new Blob([createdConfig.value], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = createdName.value + '.conf'
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  clearCreatedConfig()
}

async function revoke(device: Device) {
  const accepted = await confirmAction({
    title: t('Révoquer cet appareil ?'),
    message: t('La connexion WireGuard de ') + device.name + t(' sera immédiatement supprimée. Cette action est irréversible.'),
    confirmLabel: t('Révoquer'),
    danger: true,
  })
  if (!accepted) return
  revoking.value = device.name
  error.value = ''
  message.value = ''
  try {
    await api.delete('/wireguard/devices/' + encodeURIComponent(device.name))
    if (qrName.value === device.name) hideQr()
    if (createdName.value === device.name) {
      createdConfig.value = ''
      createdName.value = ''
    }
    message.value = t('Appareil révoqué.')
    await load()
  } catch (reason) {
    error.value = apiError(reason, t('Impossible de révoquer cet appareil.'))
  } finally {
    revoking.value = ''
  }
}

onMounted(load)
</script>

<template>
  <section class="panel wireguard-devices-panel" aria-labelledby="wireguard-devices-heading">
    <div class="section-heading">
      <div>
        <p class="eyebrow">{{ t('ACCÈS VPN') }}</p>
        <h2 id="wireguard-devices-heading">{{ t('Appareils WireGuard') }}</h2>
      </div>
      <span class="role-label">{{ devices.length }} {{ t('appareil(s)') }}</span>
    </div>
    <p class="muted">{{ t('Crée un profil VPN par appareil et révoque immédiatement un appareil perdu ou compromis.') }}</p>

    <form class="device-form" @submit.prevent="createDevice">
      <label>
        {{ t('Nom de l’appareil') }}
        <input v-model.trim="form.name" required minlength="1" maxlength="32" pattern="[a-z0-9][a-z0-9_-]{0,31}" autocomplete="off" placeholder="pixel-5">
      </label>
      <label>
        {{ t('Profil réseau') }}
        <select v-model="form.profile">
          <option value="lan">{{ t('LAN — accès réseau privé') }}</option>
          <option value="backup">{{ t('Backup — accès sauvegarde limité') }}</option>
          <option value="internet">{{ t('Internet — sortie Internet uniquement') }}</option>
          <option value="tor">{{ t('Tor — sortie Tor') }}</option>
        </select>
      </label>
      <button type="submit" class="primary-button" :disabled="saving">{{ saving ? t('Création…') : t('Créer l’appareil') }}</button>
    </form>

    <p v-if="error" class="form-error" role="alert">{{ error }}</p>
    <p v-else-if="message" class="form-success" role="status">{{ message }}</p>

    <section v-if="createdConfig" class="created-config" aria-live="polite">
      <h3>{{ t('Configuration de') }} {{ createdName }}</h3>
      <p class="muted">{{ t('Cette configuration contient la clé privée du client. Ne la partage pas et conserve-la uniquement sur l’appareil concerné.') }}</p>
      <button type="button" class="secondary-button" @click="downloadConfig">{{ t('Télécharger le fichier .conf') }}</button>
      <button type="button" class="secondary-button" @click="clearCreatedConfig">{{ t('Effacer la configuration de l’écran') }}</button>
      <details>
        <summary>{{ t('Afficher la configuration (secret)') }}</summary>
        <textarea readonly rows="12" :value="createdConfig" spellcheck="false" />
      </details>
    </section>

    <section v-if="qrUrl" class="qr-view" aria-live="polite">
      <div><h3>{{ t('QR WireGuard —') }} {{ qrName }}</h3><p class="muted">{{ t('Scanne ce code depuis l’application WireGuard du téléphone. Traite le QR comme un secret : il contient la clé privée du client.') }}</p></div>
      <img :src="qrUrl" :alt="t('QR code de configuration WireGuard pour ') + qrName">
      <button type="button" class="secondary-button" @click="hideQr">{{ t('Masquer le QR') }}</button>
    </section>

    <div class="table-wrap">
      <p v-if="loading" class="muted">{{ t('Chargement des appareils…') }}</p>
      <p v-else-if="!devices.length" class="muted">{{ t('Aucun appareil WireGuard configuré.') }}</p>
      <table v-else>
        <thead><tr><th>{{ t('Appareil') }}</th><th>{{ t('Profil') }}</th><th>{{ t('Adresse VPN') }}</th><th>{{ t('Sortie') }}</th><th>{{ t('Action') }}</th></tr></thead>
        <tbody>
          <tr v-for="device in devices" :key="device.name">
            <td>{{ device.name }}</td><td>{{ device.profile }}</td><td>{{ device.address }}</td><td>{{ device.exit }}</td>
            <td class="actions"><button type="button" class="secondary-button" :disabled="Boolean(downloading)" @click="exportConfig(device)">{{ downloading === device.name ? t('Export…') : t('Télécharger') }}</button><button type="button" class="secondary-button" :disabled="Boolean(qrLoading)" @click="showQr(device)">{{ qrLoading === device.name ? t('QR…') : t('QR') }}</button><button type="button" class="danger-button" :disabled="Boolean(revoking)" @click="revoke(device)">{{ revoking === device.name ? t('Révocation…') : t('Révoquer') }}</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.wireguard-devices-panel{margin-bottom:20px}
.device-form{display:grid;grid-template-columns:minmax(160px,1fr) minmax(200px,1fr) auto;gap:12px;align-items:end;margin:18px 0}
.device-form label{display:grid;gap:6px;color:var(--text-secondary,#94a3b8);font-size:.85rem}
.device-form input,.device-form select,.created-config textarea{width:100%;padding:10px 12px;border:1px solid var(--border,#334155);border-radius:8px;background:var(--surface,#0f172a);color:var(--text,#e2e8f0)}
.created-config{margin:18px 0;padding:14px;border:1px solid var(--border,#334155);border-radius:10px}.qr-view{display:flex;align-items:center;gap:18px;flex-wrap:wrap;margin:18px 0;padding:14px;border:1px solid var(--border,#334155);border-radius:10px}.qr-view img{width:220px;height:220px;object-fit:contain;background:white;padding:8px;border-radius:8px}
.created-config textarea{display:block;margin-top:10px;font-family:monospace;font-size:.78rem}
.created-config details{margin-top:12px}
.created-config summary{cursor:pointer;color:var(--text-secondary,#94a3b8)}
.form-success{color:var(--success,#22c55e)}
.table-wrap{overflow-x:auto;margin-top:16px}
table{width:100%;border-collapse:collapse;text-align:left}
th,td{padding:10px 12px;border-bottom:1px solid #263449;white-space:nowrap}
th{color:#94a3b8;font-size:.8rem;font-weight:600}
td{color:#e2e8f0;font-size:.9rem}.actions{display:flex;gap:8px}
.danger-button{border:1px solid #b91c1c;border-radius:7px;padding:7px 10px;background:transparent;color:#fca5a5}
@media(max-width:700px){.device-form{grid-template-columns:1fr}}
</style>
