<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from '../i18n'
import { api, apiError } from '../services/api'
import { parseWireGuardClientConfig } from '../services/wireguard-config.js'

const { t } = useI18n()
const interfaceName = ref('wg0')
const addresses = ref('10.8.0.2/32')
const peerPublicKey = ref('')
const endpointHost = ref('')
const endpointPort = ref('51820')
const allowedIps = ref('10.8.0.0/24')
const keepalive = ref('25')
const loading = ref(false)
const error = ref('')
const result = ref<{ success: true } | { success: false; errors: Array<{ field: string; code: string }> } | null>(null)
const importMessage = ref('')
const importError = ref('')

async function importConfig(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  importMessage.value = ''
  importError.value = ''
  result.value = null
  if (!file) return
  try {
    if (file.size > 16 * 1024) throw new Error('wireguard-config-invalid')
    const parsed = parseWireGuardClientConfig(await file.text())
    addresses.value = parsed.addresses.join(', ')
    peerPublicKey.value = parsed.peerPublicKey
    endpointHost.value = parsed.endpointHost
    endpointPort.value = parsed.endpointPort
    allowedIps.value = parsed.allowedIps.join(', ')
    keepalive.value = parsed.keepalive
    importMessage.value = t('Configuration importée localement. Les clés privées et prépartagées restent dans le navigateur et ne sont pas envoyées.')
  } catch {
    importError.value = t('Fichier WireGuard invalide ou contenant des directives non prises en charge.')
  } finally {
    input.value = ''
  }
}

function splitCidrs(value: string): string[] {
  return value.split(',').map(item => item.trim()).filter(Boolean)
}

async function preflight() {
  error.value = ''
  result.value = null
  const port = Number(endpointPort.value)
  const keepaliveValue = keepalive.value.trim() === '' ? undefined : Number(keepalive.value)
  if (!Number.isInteger(port) || port < 1 || port > 65535
    || keepaliveValue !== undefined && (!Number.isInteger(keepaliveValue) || keepaliveValue < 0 || keepaliveValue > 120)) {
    error.value = t('Port ou keepalive invalide.')
    return
  }
  const profile = {
    interfaceName: interfaceName.value.trim(),
    addresses: splitCidrs(addresses.value),
    peerPublicKey: peerPublicKey.value.trim(),
    endpoint: { host: endpointHost.value.trim(), port },
    allowedIps: splitCidrs(allowedIps.value),
    ...(keepaliveValue === undefined ? {} : { persistentKeepaliveSeconds: keepaliveValue }),
  }
  loading.value = true
  try {
    const response = await api.post<typeof result.value>('/host-network/wireguard/preflight', profile)
    result.value = response.data
  } catch (reason) {
    error.value = apiError(reason, t('Prévalidation WireGuard indisponible.'))
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <section class="wireguard-preflight" aria-labelledby="wireguard-preflight-heading">
    <div class="section-heading">
      <div>
        <h3 id="wireguard-preflight-heading">{{ t('Prévalidation WireGuard') }}</h3>
        <p class="muted">{{ t('Vérifie les routes de gestion et l’adresse du serveur avant toute configuration.') }}</p>
      </div>
    </div>
    <div class="wireguard-import">
      <label>
        <span>{{ t('Importer un fichier client WireGuard (.conf)') }}</span>
        <input type="file" accept=".conf,text/plain" @change="importConfig">
      </label>
      <p class="muted">{{ t('Le fichier est lu localement. PrivateKey et PresharedKey ne quittent jamais le navigateur ; seul le profil public est envoyé pour prévalidation.') }}</p>
      <p v-if="importError" class="form-error" role="alert">{{ importError }}</p>
      <p v-else-if="importMessage" class="form-success" role="status">{{ importMessage }}</p>
    </div>
    <form class="wireguard-preflight-form" @submit.prevent="preflight">
      <label>
        <span>{{ t('Nom de l’interface') }}</span>
        <input v-model="interfaceName" required maxlength="15" autocomplete="off">
      </label>
      <label>
        <span>{{ t('Adresses locales (CIDR, séparées par des virgules)') }}</span>
        <input v-model="addresses" required autocomplete="off" placeholder="10.8.0.2/32">
      </label>
      <label>
        <span>{{ t('Clé publique du pair') }}</span>
        <input v-model="peerPublicKey" required autocomplete="off" spellcheck="false">
      </label>
      <label>
        <span>{{ t('Hôte du serveur VPN') }}</span>
        <input v-model="endpointHost" required autocomplete="off" spellcheck="false">
      </label>
      <label>
        <span>{{ t('Port UDP') }}</span>
        <input v-model="endpointPort" required inputmode="numeric">
      </label>
      <label>
        <span>{{ t('Réseaux autorisés (CIDR, séparés par des virgules)') }}</span>
        <input v-model="allowedIps" required autocomplete="off" placeholder="10.8.0.0/24">
      </label>
      <label>
        <span>{{ t('Keepalive (secondes, facultatif)') }}</span>
        <input v-model="keepalive" inputmode="numeric">
      </label>
      <p class="muted">{{ t('Aucune clé privée n’est demandée. Cette vérification est en lecture seule : aucun tunnel ne sera créé ou activé.') }}</p>
      <button type="submit" class="secondary-button" :disabled="loading">{{ loading ? t('Vérification…') : t('Vérifier le profil') }}</button>
    </form>
    <p v-if="error" class="form-error" role="alert">{{ error }}</p>
    <p v-else-if="result?.success" class="form-success" role="status">{{ t('Profil valide : aucune route de gestion ni adresse du serveur n’est capturée.') }}</p>
    <div v-else-if="result && !result.success" class="form-error" role="status">
      <p>{{ t('Prévalidation refusée. Corrige les points suivants :') }}</p>
      <ul><li v-for="item in result.errors" :key="`${item.field}-${item.code}`">{{ item.field }} · {{ item.code }}</li></ul>
    </div>
  </section>
</template>

<style scoped>
.wireguard-preflight{margin-top:20px;padding-top:16px;border-top:1px solid var(--border-color,#263449)}
.wireguard-import{display:grid;gap:8px;margin:12px 0 16px;padding:12px;border:1px solid var(--border-color,#263449);border-radius:8px}
.wireguard-import label{display:flex;flex-direction:column;gap:6px;color:var(--text-secondary,#94a3b8);font-size:.85rem}
.wireguard-import input{max-width:100%;color:var(--text-primary,#e2e8f0)}
.wireguard-preflight-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.wireguard-preflight-form label{display:flex;flex-direction:column;gap:6px;color:var(--text-secondary,#94a3b8);font-size:.85rem}
.wireguard-preflight-form input{width:100%;min-width:0;padding:9px 10px;border:1px solid var(--border-color,#334155);border-radius:8px;background:var(--surface-raised,#111827);color:var(--text-primary,#e2e8f0)}
.wireguard-preflight-form>p,.wireguard-preflight-form>button{grid-column:1/-1}
.wireguard-preflight-form button{justify-self:start}
.form-success{color:var(--success,#22c55e)}
</style>
