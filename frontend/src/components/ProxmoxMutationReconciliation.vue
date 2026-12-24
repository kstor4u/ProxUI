<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, apiError } from '../services/api'
import { canSubmitMutationReconciliation, mutationReconciliationConfirmation } from '../services/proxmoxMutationReconciliation.js'

interface Receipt {
  operationId: string
  state: string
  responseStatus: number | null
  taskId: string | null
  errorCode: string | null
  reconciliation?: {
    effectState: 'verified_complete' | 'verified_no_effect'
    evidenceRef: string
    evidenceDigest: string
    note: string | null
    reviewedAt: string
    reviewedBy: string
  } | null
}

const props = defineProps<{ serverId: string }>()
const receipts = ref<Receipt[]>([])
const selectedId = ref('')
const effectState = ref<'verified_complete' | 'verified_no_effect'>('verified_complete')
const evidenceRef = ref('')
const evidenceDigest = ref('')
const note = ref('')
const confirmation = ref('')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const success = ref('')
let loadSequence = 0

const selected = computed(() => receipts.value.find(receipt => receipt.operationId === selectedId.value) ?? null)
const requiredConfirmation = computed(() => selected.value ? mutationReconciliationConfirmation(selected.value.operationId) : '')
const canSubmit = computed(() => canSubmitMutationReconciliation({
  operationId: selected.value?.operationId ?? '',
  alreadyReconciled: Boolean(selected.value?.reconciliation),
  evidenceRef: evidenceRef.value,
  evidenceDigest: evidenceDigest.value,
  note: note.value,
  confirmation: confirmation.value,
  saving: saving.value,
}))

async function load() {
  const sequence = ++loadSequence
  if (!props.serverId) { receipts.value = []; return }
  loading.value = true
  error.value = ''
  try {
    const response = await api.get<{ receipts: Receipt[] }>('/proxmox/servers/' + encodeURIComponent(props.serverId) + '/mutations?limit=100')
    if (sequence !== loadSequence) return
    receipts.value = response.data.receipts
    if (!receipts.value.some(receipt => receipt.operationId === selectedId.value)) selectedId.value = ''
  } catch (cause) {
    if (sequence === loadSequence) error.value = apiError(cause, 'Impossible de charger les opérations à réconcilier.')
  } finally {
    if (sequence === loadSequence) loading.value = false
  }
}

function selectReceipt(receipt: Receipt) {
  selectedId.value = receipt.operationId
  effectState.value = 'verified_complete'
  evidenceRef.value = ''
  evidenceDigest.value = ''
  note.value = ''
  confirmation.value = ''
  success.value = ''
  error.value = ''
}

async function submitReconciliation() {
  if (!selected.value || !canSubmit.value) return
  saving.value = true
  error.value = ''
  success.value = ''
  try {
    await api.post(
      '/proxmox/servers/' + encodeURIComponent(props.serverId) + '/mutations/' + encodeURIComponent(selected.value.operationId) + '/reconciliation',
      {
        effectState: effectState.value,
        evidenceRef: evidenceRef.value,
        evidenceDigest: evidenceDigest.value,
        ...(note.value.trim() ? { note: note.value.trim() } : {}),
      },
    )
    success.value = 'La preuve est enregistrée. Le reçu reste inconnu et aucune nouvelle mutation ne sera envoyée.'
    selectedId.value = ''
    confirmation.value = ''
    evidenceRef.value = ''
    evidenceDigest.value = ''
    note.value = ''
    await load()
  } catch (cause) {
    error.value = apiError(cause, 'Impossible d’enregistrer la preuve de réconciliation.')
  } finally {
    saving.value = false
  }
}

watch(() => props.serverId, () => {
  selectedId.value = ''
  void load()
}, { immediate: true })
</script>

<template>
  <section class="panel mutation-reconciliation" aria-labelledby="mutation-reconciliation-title">
    <div class="section-heading">
      <div>
        <p class="eyebrow">SÉCURITÉ / MUTATIONS</p>
        <h2 id="mutation-reconciliation-title">Opérations Proxmox à réconcilier</h2>
      </div>
      <button class="text-button" type="button" :disabled="loading || saving" @click="load">Actualiser</button>
    </div>
    <p class="muted">Les opérations ci-dessous ont une issue inconnue. Une preuve peut être annexée une seule fois par un administrateur.</p>
    <p class="notice" role="note">Enregistrer une preuve ne change jamais l’état de l’opération, ne libère aucun verrou et n’autorise aucun nouvel envoi vers Proxmox.</p>
    <p v-if="loading" class="muted" role="status">Chargement des reçus…</p>
    <p v-else-if="error" class="form-error" role="alert">{{ error }}</p>
    <p v-else-if="!receipts.length" class="muted">Aucune opération en attente de réconciliation.</p>
    <ul v-else class="mutation-receipt-list">
      <li v-for="receipt in receipts" :key="receipt.operationId">
        <button class="mutation-receipt" type="button" :aria-pressed="selectedId === receipt.operationId" @click="selectReceipt(receipt)">
          <span><strong>{{ receipt.operationId }}</strong><small>{{ receipt.errorCode || 'Issue inconnue' }} · {{ receipt.taskId || 'UPID indisponible' }}</small></span>
          <span class="role-label">{{ receipt.reconciliation ? 'Preuve enregistrée' : 'Inconnu' }}</span>
        </button>
        <p v-if="receipt.reconciliation" class="muted mutation-evidence">
          {{ receipt.reconciliation.effectState === 'verified_complete' ? 'Effet déclaré terminé' : 'Absence d’effet déclarée' }}
          · {{ new Date(receipt.reconciliation.reviewedAt).toLocaleString() }}
          · SHA-256 {{ receipt.reconciliation.evidenceDigest }}
        </p>
      </li>
    </ul>

    <form v-if="selected && !selected.reconciliation" class="mutation-evidence-form" @submit.prevent="submitReconciliation">
      <h3>Joindre une preuve à {{ selected.operationId }}</h3>
      <label>Évaluation de l’effet
        <select v-model="effectState">
          <option value="verified_complete">Effet vérifié comme terminé</option>
          <option value="verified_no_effect">Absence d’effet vérifiée</option>
        </select>
      </label>
      <label>Référence HTTPS de la preuve
        <input v-model.trim="evidenceRef" type="url" maxlength="512" placeholder="https://…" required>
      </label>
      <label>Empreinte SHA-256 de la preuve
        <input v-model.trim="evidenceDigest" type="text" minlength="64" maxlength="64" pattern="[a-f0-9]{64}" placeholder="64 caractères hexadécimaux" required>
      </label>
      <label>Note opérateur (facultative)
        <textarea v-model="note" maxlength="1000" rows="2" />
      </label>
      <label>Confirmation obligatoire : <code>{{ requiredConfirmation }}</code>
        <input v-model="confirmation" type="text" autocomplete="off" :placeholder="requiredConfirmation" required>
      </label>
      <button class="primary-button" type="submit" :disabled="!canSubmit"> {{ saving ? 'Enregistrement…' : 'Enregistrer la preuve' }} </button>
    </form>
    <p v-if="success" class="notice" role="status">{{ success }}</p>
  </section>
</template>

<style scoped>
.mutation-reconciliation{margin-top:1.25rem}
.mutation-receipt-list{display:grid;gap:.55rem;list-style:none;padding:0;margin:1rem 0}
.mutation-receipt{display:flex;align-items:center;justify-content:space-between;gap:1rem;width:100%;padding:.85rem 1rem;text-align:left;border:1px solid var(--surface-border);border-radius:9px;background:var(--surface-card);color:var(--text-color);cursor:pointer}
.mutation-receipt[aria-pressed=true]{border-color:var(--primary-color);outline:1px solid var(--primary-color)}
.mutation-receipt strong,.mutation-receipt small{display:block;overflow-wrap:anywhere}
.mutation-receipt small{margin-top:.25rem;color:var(--text-color-secondary)}
.mutation-evidence{padding:0 .75rem;overflow-wrap:anywhere;font-size:.82rem}
.mutation-evidence-form{display:grid;gap:.8rem;margin-top:1rem;padding:1rem;border:1px solid var(--surface-border);border-radius:10px}
.mutation-evidence-form label{display:grid;gap:.35rem;color:var(--text-color-secondary);font-size:.9rem}
.mutation-evidence-form input,.mutation-evidence-form select,.mutation-evidence-form textarea{width:100%;min-width:0;padding:.65rem .75rem;border:1px solid var(--surface-border);border-radius:7px;background:var(--surface-card);color:var(--text-color)}
.mutation-evidence-form code{overflow-wrap:anywhere;color:var(--text-color)}
@media(max-width:600px){.mutation-receipt{align-items:flex-start;flex-direction:column}}
</style>
