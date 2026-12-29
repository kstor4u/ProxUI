<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from '../i18n'
import { api, apiError } from '../services/api'
import { confirmAction } from '../services/confirm'

interface Device { id: string; label: string; fingerprint: string; createdAt: string }
const { t } = useI18n()
const devices = ref<Device[]>([])
const loading = ref(true)
const saving = ref(false)
const revoking = ref('')
const error = ref('')
const message = ref('')
const form = ref({ id: '', label: '', publicKey: '' })

async function load() {
  loading.value = true
  error.value = ''
  try {
    const response = await api.get<{ devices: Device[] }>('/ssh/devices')
    devices.value = response.data.devices
  } catch (reason) {
    error.value = apiError(reason, t('Gestionnaire SSH indisponible. Vérifie le service d’accès sur l’hôte Proxmox.'))
  } finally {
    loading.value = false
  }
}

async function addDevice() {
  if (saving.value) return
  const accepted = await confirmAction({
    title: t('Autoriser cet appareil en SSH ?'),
    message: t('La clé publique sera ajoutée au compte administrateur de l’hôte Proxmox. L’appareil pourra ouvrir une session SSH avec les droits de ce compte ; vérifie que tu as collé la clé publique du bon appareil.'),
    confirmLabel: t('Autoriser cet appareil'),
    danger: true,
  })
  if (!accepted) return
  saving.value = true
  error.value = ''
  message.value = ''
  try {
    const response = await api.post<{ device: Device }>('/ssh/devices', form.value)
    message.value = t('Clé SSH ajoutée pour ') + response.data.device.label + '.'
    form.value = { id: '', label: '', publicKey: '' }
    await load()
  } catch (reason) {
    error.value = apiError(reason, t('Impossible d’ajouter cette clé SSH.'))
  } finally {
    saving.value = false
  }
}

async function revoke(device: Device) {
  const accepted = await confirmAction({
    title: t('Révoquer cette clé SSH ?'),
    message: t('L’appareil ') + device.label + t(' ne pourra plus ouvrir de session SSH sur l’hôte Proxmox.'),
    confirmLabel: t('Révoquer'),
    danger: true,
  })
  if (!accepted) return
  revoking.value = device.id
  error.value = ''
  message.value = ''
  try {
    await api.delete('/ssh/devices/' + encodeURIComponent(device.id))
    message.value = t('Clé SSH révoquée.')
    await load()
  } catch (reason) {
    error.value = apiError(reason, t('Impossible de révoquer cette clé SSH.'))
  } finally {
    revoking.value = ''
  }
}

onMounted(load)
</script>

<template>
  <section class="panel ssh-devices-panel" aria-labelledby="ssh-devices-heading">
    <div class="section-heading">
      <div>
        <p class="eyebrow">{{ t('ACCÈS ADMINISTRATEUR') }}</p>
        <h2 id="ssh-devices-heading">{{ t('Clés SSH par appareil') }}</h2>
      </div>
      <span class="role-label">{{ devices.length }} {{ t('clé(s) gérée(s)') }}</span>
    </div>
    <p class="muted">{{ t('Ces clés autorisent la connexion au compte administrateur non-root de l’hôte Proxmox. Elles ne sont pas publiées sur Internet : utilise de préférence le VPN.') }}</p>
    <form class="ssh-form" @submit.prevent="addDevice">
      <label>
        {{ t('Identifiant appareil') }}
        <input v-model.trim="form.id" required maxlength="32" pattern="[a-z0-9][a-z0-9_-]{0,31}" placeholder="pixel-5" autocomplete="off">
      </label>
      <label>
        {{ t('Nom affiché') }}
        <input v-model.trim="form.label" required maxlength="64" placeholder="Pixel 5">
      </label>
      <label class="key-field">
        {{ t('Clé publique SSH (.pub)') }}
        <textarea v-model.trim="form.publicKey" required rows="3" maxlength="4096" placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA… appareil" spellcheck="false" />
      </label>
      <p class="muted key-help">{{ t('Génère une clé Ed25519 dans Termius, puis colle uniquement le contenu du fichier .pub. La clé privée reste sur ton appareil et n’est jamais envoyée à ProxUI.') }}</p>
      <button type="submit" class="primary-button" :disabled="saving">{{ saving ? t('Ajout…') : t('Autoriser cet appareil') }}</button>
    </form>
    <p v-if="error" class="form-error" role="alert">{{ error }}</p>
    <p v-else-if="message" class="form-success" role="status">{{ message }}</p>
    <div class="table-wrap">
      <p v-if="loading" class="muted">{{ t('Chargement des clés SSH…') }}</p>
      <p v-else-if="!devices.length" class="muted">{{ t('Aucune clé SSH gérée depuis ProxUI.') }}</p>
      <table v-else>
        <thead><tr><th>{{ t('Appareil') }}</th><th>{{ t('Empreinte') }}</th><th>{{ t('Ajoutée le') }}</th><th>{{ t('Action') }}</th></tr></thead>
        <tbody>
          <tr v-for="device in devices" :key="device.id">
            <td><strong>{{ device.label }}</strong><small>{{ device.id }}</small></td>
            <td class="fingerprint">{{ device.fingerprint }}</td>
            <td>{{ new Date(device.createdAt).toLocaleString() }}</td>
            <td><button type="button" class="danger-button" :disabled="Boolean(revoking)" @click="revoke(device)">{{ revoking === device.id ? t('Révocation…') : t('Révoquer') }}</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.ssh-devices-panel{margin-bottom:20px}
.ssh-form{display:grid;grid-template-columns:repeat(2,minmax(160px,1fr));gap:12px;align-items:end;margin:18px 0}
.ssh-form label{display:grid;gap:6px;color:var(--text-secondary,#94a3b8);font-size:.85rem}
.ssh-form input,.ssh-form textarea{width:100%;padding:10px 12px;border:1px solid var(--border,#334155);border-radius:8px;background:var(--surface,#0f172a);color:var(--text,#e2e8f0)}
.key-field,.key-help,.ssh-form button{grid-column:1/-1}
.ssh-form textarea{font-family:monospace;font-size:.8rem}
.key-help{margin:0}
.form-success{color:var(--success,#22c55e)}
.table-wrap{overflow-x:auto;margin-top:16px}
table{width:100%;border-collapse:collapse;text-align:left}
th,td{padding:10px 12px;border-bottom:1px solid #263449;white-space:nowrap}
th{color:#94a3b8;font-size:.8rem;font-weight:600}
td{color:#e2e8f0;font-size:.9rem}
td small{display:block;color:#94a3b8;margin-top:3px}
.fingerprint{font-family:monospace;font-size:.8rem}
.danger-button{border:1px solid #b91c1c;border-radius:7px;padding:7px 10px;background:transparent;color:#fca5a5}
@media(max-width:700px){.ssh-form{grid-template-columns:1fr}}
</style>
