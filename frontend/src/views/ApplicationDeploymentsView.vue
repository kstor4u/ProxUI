<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { api, apiError } from '../services/api'
import {
  getApplicationDeploymentPlan,
  listApplicationDeploymentPlans,
  createApplicationDeploymentPreview,
  createApplicationDeploymentPreviewBatch,
  type ApplicationDeploymentBatchPreviewResult,
  approveApplicationDeploymentPlan,
  revokeApplicationDeploymentPlanApproval,
  listApplicationDeploymentPlanEvents,
  type ApplicationDeploymentPlanEvent,
  downloadApplicationDeploymentPlanExport,
  type ApplicationDeploymentPlan,
} from '../services/applicationDeployments'
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'
import { validateApplicationTemplateParameters } from '../services/applicationTemplateParameters'

const { t } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const plans = ref<ApplicationDeploymentPlan[]>([])
const selected = ref<ApplicationDeploymentPlan | null>(null)
const timeline = ref<ApplicationDeploymentPlanEvent[]>([])
const loading = ref(false)
const detailLoading = ref(false)
const error = ref('')
const creating = ref(false)
type TemplateOption = { templateId: string; appId: string; appVersion: string; trustState: string; spec: { resources: { minimum: { vcpu: number; memoryMiB: number; diskGiB: number }; recommended: { vcpu: number; memoryMiB: number; diskGiB: number } }; disk: { sizeGiB: number }; parameters: Array<{ key: string; type: 'string' | 'integer' | 'boolean' | 'secret'; required: boolean; description: string; defaultValue?: string | number | boolean; minLength?: number; maxLength?: number; minimum?: number; maximum?: number; allowedValues?: Array<string | number | boolean> }> } }
const templates = ref<TemplateOption[]>([])
const selectedTemplate = computed(() => templates.value.find((item) => item.templateId + '@' + item.appVersion === templateSelection.value))
const parameterValues = ref<Record<string, string | number | boolean>>({})
const parameterErrors = computed(() => validateApplicationTemplateParameters(selectedTemplate.value?.spec.parameters ?? [], parameterValues.value))
const customResourceErrors = computed(() => {
  if (resourceProfile.value !== 'custom' || !selectedTemplate.value) return []
  const minimum = selectedTemplate.value.spec.resources.minimum
  const values = customResources.value
  const errors: string[] = []
  if (!Number.isSafeInteger(values.vcpu) || values.vcpu < minimum.vcpu || values.vcpu > 256) errors.push(t('vCPU doit respecter le minimum déclaré et la limite de 256.'))
  if (!Number.isSafeInteger(values.memoryMiB) || values.memoryMiB < minimum.memoryMiB || values.memoryMiB > 1048576) errors.push(t('La mémoire doit respecter le minimum déclaré et la limite globale.'))
  if (!Number.isSafeInteger(values.diskGiB) || values.diskGiB < Math.max(minimum.diskGiB, selectedTemplate.value.spec.disk.sizeGiB) || values.diskGiB > 1048576) errors.push(t('Le disque doit respecter la taille du template et la limite globale.'))
  return errors
})
function parameterErrorMessage(key: string) {
  const code = parameterErrors.value.find((item) => item.key === key)?.code
  if (!code) return ''
  return t(({ required: 'Champ obligatoire', type: 'Type de valeur invalide', minimum: 'Valeur inférieure au minimum', maximum: 'Valeur supérieure au maximum', min_length: 'Valeur trop courte', max_length: 'Valeur trop longue', allowed_value: 'Valeur non autorisée' })[code])
}
const templateSelection = ref('')
const servers = ref<Array<{ id: string; name: string }>>([])
const serverId = ref('')
const nodeName = ref('')
const nodeOptions = ref<string[]>([])
const guestId = ref(100)
const resourceProfile = ref<'minimal' | 'recommended' | 'custom'>('minimal')
const customResources = ref({ vcpu: 2, memoryMiB: 2048, diskGiB: 20 })
const batchGuestIds = ref('')
const batchStopOnError = ref(true)
const batchResults = ref<ApplicationDeploymentBatchPreviewResult[]>([])
const approvalConfirmation = ref('')
const revocationConfirmation = ref('')

async function loadNodes(serverIdValue: string) {
  nodeOptions.value = []
  nodeName.value = ''
  if (!serverIdValue) return
  try {
    const response = await api.get<{ nodes: Array<{ node: string }> }>('/proxmox/servers/' + encodeURIComponent(serverIdValue) + '/infrastructure')
    nodeOptions.value = response.data.nodes.map((item) => item.node).filter((value) => /^[A-Za-z0-9._-]{1,64}$/.test(value))
    if (nodeOptions.value.length) nodeName.value = nodeOptions.value[0]!
  } catch (cause) { error.value = apiError(cause, t('Impossible de charger les nœuds Proxmox.')) }
}

async function loadOptions() {
  try {
    const [templateResponse, serverResponse] = await Promise.all([
      api.get<{ templates: typeof templates.value }>('/catalog/templates', { params: { limit: 100, offset: 0 } }),
      api.get<{ servers: typeof servers.value }>('/proxmox/servers'),
    ])
    templates.value = templateResponse.data.templates
    servers.value = serverResponse.data.servers
    if (!templateSelection.value && templates.value.length) templateSelection.value = templates.value[0]!.templateId + '@' + templates.value[0]!.appVersion
    if (!serverId.value && servers.value.length) serverId.value = servers.value[0]!.id
  } catch (cause) { error.value = apiError(cause, t('Impossible de charger les cibles et templates.')) }
}

function resetParameterValues() {
  const values: Record<string, string | number | boolean> = {}
  for (const definition of selectedTemplate.value?.spec.parameters ?? []) {
    if (definition.defaultValue !== undefined) values[definition.key] = definition.defaultValue
    else if (definition.type === 'boolean') values[definition.key] = false
    else values[definition.key] = ''
  }
  parameterValues.value = values
  const resources = selectedTemplate.value?.spec.resources
  if (resources) customResources.value = { ...resources.recommended }
}

function collectParameters() {
  const values: Record<string, unknown> = {}
  for (const definition of selectedTemplate.value?.spec.parameters ?? []) {
    const value = parameterValues.value[definition.key]
    if (value === undefined || value === '') continue
    values[definition.key] = definition.type === 'secret' ? { secretRef: String(value) }
      : definition.type === 'integer' ? Number(value) : value
  }
  return values
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    plans.value = await listApplicationDeploymentPlans()
    if (selected.value) {
      selected.value = plans.value.find((plan) => plan._id === selected.value?._id) ?? null
    }
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger l’historique des prévisualisations.'))
  } finally { loading.value = false }
}

async function openBatchResult(planId?: string) {
  if (!planId) return
  const plan = plans.value.find((item) => item._id === planId)
  if (plan) await openPlan(plan)
}

async function openPlan(plan: ApplicationDeploymentPlan) {
  detailLoading.value = true
  error.value = ''
  try { selected.value = await getApplicationDeploymentPlan(plan._id) }
  catch (cause) { error.value = apiError(cause, t('Impossible de charger cette prévisualisation.')) }
  finally { detailLoading.value = false }
}

function eventLabel(type: ApplicationDeploymentPlanEvent['type']) {
  return t(({ 'preview.created': 'Prévisualisation créée', 'preview.reused': 'Prévisualisation réutilisée', 'preview.invalidated': 'Prévisualisation invalidée', 'preview.expired': 'Prévisualisation expirée', 'preview.approved': 'Prévisualisation approuvée', 'preview.revoked': 'Approbation révoquée' })[type])
}

function statusLabel(status: ApplicationDeploymentPlan['status']) {
  return t(({ preview: 'Prévisualisation fraîche', blocked: 'Bloquée', invalidated: 'Invalidée', expired: 'Expirée', approved: 'Approuvée', revoked: 'Approbation révoquée' })[status])
}

function integrationCheckState(code: 'dns-evidence' | 'tls-evidence') {
  return selected.value?.preview.checks.find((check) => check.code === code)?.state ?? 'unknown'
}

function dependencyGraphDependencies(node: string) {
  return selected.value?.preview.dependencyGraph?.edges.filter((edge) => edge.from === node).map((edge) => edge.to) ?? []
}

async function createPreview() {
  creating.value = true
  error.value = ''
  try {
    if (!selectedTemplate.value) throw new Error('template-selection')
    if (parameterErrors.value.length) throw new Error('template-parameters-invalid')
    const parameters = collectParameters()
    const separator = templateSelection.value.lastIndexOf('@')
    if (separator <= 0) throw new Error('template-selection')
    const templateId = templateSelection.value.slice(0, separator)
    const appVersion = templateSelection.value.slice(separator + 1)
    const targets = batchGuestIds.value.trim() ? batchGuestIds.value.split(/[,;\s]+/).filter(Boolean).map((token) => {
      const separatorIndex = token.lastIndexOf(':')
      const node = separatorIndex > 0 ? token.slice(0, separatorIndex) : nodeName.value.trim()
      const guestId = Number(separatorIndex > 0 ? token.slice(separatorIndex + 1) : token)
      return { node, guestId }
    }) : []
    if (targets.length) {
      const targetKeys = targets.map((target) => target.node + ':' + target.guestId)
      if (targets.length > 10 || targets.some((target) => !target.node || target.node.length > 64 || !Number.isSafeInteger(target.guestId) || target.guestId < 100) || new Set(targetKeys).size !== targetKeys.length) {
        throw new Error('batch-targets')
      }
      const result = await createApplicationDeploymentPreviewBatch({
        templateId, appVersion, serverId: serverId.value, targets, parameters, resourceProfile: resourceProfile.value,
        ...(resourceProfile.value === 'custom' ? { customResources: { ...customResources.value } } : {}), stopOnError: batchStopOnError.value,
      })
      batchResults.value = result.results
      await load()
      const firstPlan = result.results.find((item) => item.planId)
      const selectedPlan = firstPlan ? plans.value.find((item) => item._id === firstPlan.planId) : undefined
      if (selectedPlan) await openPlan(selectedPlan)
    } else {
      batchResults.value = []
      const result = await createApplicationDeploymentPreview({
        templateId, appVersion, serverId: serverId.value, node: nodeName.value.trim(), guestId: guestId.value, parameters,
        resourceProfile: resourceProfile.value,
        ...(resourceProfile.value === 'custom' ? { customResources: { ...customResources.value } } : {}),
      })
      await load()
      await openPlan(result.plan)
    }
  } catch (cause) { error.value = apiError(cause, t('Impossible de créer cette prévisualisation.')) }
  finally { creating.value = false }
}

async function approveSelected() {
  if (!selected.value) return
  error.value = ''
  if (!selectedTemplate.value) { error.value = t('Sélectionnez un template.'); return }
  const parameters = collectParameters()
  try {
    const result = await approveApplicationDeploymentPlan({ planId: selected.value._id, expectedPlanDigest: selected.value.planDigest, confirmation: approvalConfirmation.value, parameters })
    selected.value = result.plan
    timeline.value = await listApplicationDeploymentPlanEvents(result.plan._id)
    approvalConfirmation.value = ''
    await load()
  } catch (cause) {
    error.value = apiError(cause, t('L’approbation a été refusée ou la prévisualisation a changé.'))
    await load()
    const refreshed = plans.value.find((item) => item._id === selected.value?._id)
    if (refreshed) await openPlan(refreshed)
  }
}

async function revokeSelected() {
  if (!selected.value) return
  error.value = ''
  try {
    const result = await revokeApplicationDeploymentPlanApproval({
      planId: selected.value._id, expectedPlanDigest: selected.value.planDigest, confirmation: revocationConfirmation.value,
    })
    selected.value = result.plan
    timeline.value = await listApplicationDeploymentPlanEvents(result.plan._id)
    revocationConfirmation.value = ''
    await load()
  } catch (cause) {
    error.value = apiError(cause, t('La révocation a échoué.'))
    await load()
    const refreshed = plans.value.find((item) => item._id === selected.value?._id)
    if (refreshed) await openPlan(refreshed)
  }
}

async function download(format: 'json' | 'markdown') {
  if (!selected.value) return
  error.value = ''
  try { await downloadApplicationDeploymentPlanExport(selected.value._id, format) }
  catch (cause) { error.value = apiError(cause, t('Impossible de générer cet export.')) }
}

async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}
watch(serverId, (value) => { void loadNodes(value) })
watch(templateSelection, resetParameterValues, { immediate: true })
onMounted(async () => { await Promise.all([load(), loadOptions()]) })
</script>

<template>
  <main class="dashboard deployment-history-view">
    <header class="topbar">
      <div>
        <p class="eyebrow">PROXOS / V0.9</p>
        <h1>{{ t('Historique des déploiements') }}</h1>
        <p class="muted">{{ t('Prévisualisations conservées, état de fraîcheur et effets prévus. Aucun déploiement n’est exécuté depuis cette vue.') }}</p>
      </div>
      <div class="topbar-actions">
        <LocaleSwitcher />
        <button class="text-button" type="button" @click="router.push('/catalog')">{{ t('Catalogue') }}</button>
        <button class="text-button" type="button" @click="router.push('/')">{{ t('Tableau de bord') }}</button>
        <button class="text-button" type="button" @click="logout">{{ t('Déconnexion') }}</button>
      </div>
    </header>

    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>

    <section class="panel preview-request">
      <div class="section-heading"><div><p class="eyebrow">{{ t('NOUVELLE PRÉVISUALISATION') }}</p><h2>{{ t('Évaluer un déploiement') }}</h2></div></div>
      <p class="muted">{{ t('Seuls le template et la cible sont transmis. ProxUI collecte lui-même les données Proxmox en lecture seule. Les informations inconnues bloquent la revue.') }}</p>
      <form class="preview-form" @submit.prevent="createPreview">
        <label>{{ t('Template et version') }}<select v-model="templateSelection" required><option v-for="template in templates" :key="template.templateId + '@' + template.appVersion" :value="template.templateId + '@' + template.appVersion">{{ template.appId }} · {{ template.templateId }} · {{ template.appVersion }} · {{ t(template.trustState) }}</option></select></label>
        <label>{{ t('Serveur Proxmox') }}<select v-model="serverId" required><option v-for="server in servers" :key="server.id" :value="server.id">{{ server.name }}</option></select></label>
        <label>{{ t('Nœud Proxmox') }}<select v-model="nodeName" required><option v-for="node in nodeOptions" :key="node" :value="node">{{ node }}</option></select></label>
        <label>{{ t('ID VM/CT cible') }}<input v-model.number="guestId" type="number" min="100" max="999999999" step="1" :required="!batchGuestIds.trim()" :disabled="Boolean(batchGuestIds.trim())" /></label>
        <label>{{ t('Profil de ressources') }}<select v-model="resourceProfile">
          <option value="minimal">{{ t('Minimal') }}</option>
          <option value="recommended">{{ t('Recommandé') }}</option>
          <option value="custom">{{ t('Personnalisé') }}</option>
        </select></label>
        <div v-if="selectedTemplate" class="resource-profile-summary">
          <small>{{ t('Minimum déclaré') }}: {{ selectedTemplate.spec.resources.minimum.vcpu }} vCPU · {{ selectedTemplate.spec.resources.minimum.memoryMiB }} MiB · {{ Math.max(selectedTemplate.spec.resources.minimum.diskGiB, selectedTemplate.spec.disk.sizeGiB) }} GiB</small>
          <small>{{ t('Recommandé') }}: {{ selectedTemplate.spec.resources.recommended.vcpu }} vCPU · {{ selectedTemplate.spec.resources.recommended.memoryMiB }} MiB · {{ selectedTemplate.spec.resources.recommended.diskGiB }} GiB</small>
        </div>
        <div v-if="customResourceErrors.length" class="parameter-error" role="alert"><p v-for="message in customResourceErrors" :key="message">{{ message }}</p></div>
        <div v-if="resourceProfile === 'custom'" class="resource-custom-fields">
          <label>{{ t('vCPU') }}<input v-model.number="customResources.vcpu" type="number" min="1" max="256" step="1" required /></label>
          <label>{{ t('Mémoire (MiB)') }}<input v-model.number="customResources.memoryMiB" type="number" min="128" max="1048576" step="1" required /></label>
          <label>{{ t('Disque (GiB)') }}<input v-model.number="customResources.diskGiB" type="number" min="1" max="1048576" step="1" required /></label>
        </div>
        <label class="batch-targets">{{ t('Cibles VM/CT (optionnel, 10 maximum; ID ou nœud:ID)') }}<input v-model="batchGuestIds" type="text" maxlength="120" placeholder="204, pve2:205, pve3:206" autocomplete="off" /></label>
        <label class="batch-stop"><input v-model="batchStopOnError" type="checkbox" /> {{ t('Arrêter le lot au premier échec (les cibles déjà lancées terminent)') }}</label>
        <div v-if="selectedTemplate?.spec.parameters.length" class="parameter-fields">
          <h3>{{ t('Paramètres déclarés') }}</h3>
          <label v-for="parameter in selectedTemplate.spec.parameters" :key="parameter.key" class="parameter-field">
            <span><strong>{{ parameter.key }}</strong><small>{{ parameter.description }} · {{ parameter.required ? t('Obligatoire') : t('Facultatif') }}</small></span>
            <select v-if="parameter.allowedValues?.length" v-model="parameterValues[parameter.key]" :required="parameter.required">
              <option v-for="allowed in parameter.allowedValues" :key="String(allowed)" :value="allowed">{{ String(allowed) }}</option>
            </select>
            <input v-else-if="parameter.type === 'integer'" v-model.number="parameterValues[parameter.key]" type="number" :min="parameter.minimum" :max="parameter.maximum" step="1" :required="parameter.required" />
            <input v-else-if="parameter.type === 'boolean'" v-model="parameterValues[parameter.key]" type="checkbox" />
            <input v-else v-model="parameterValues[parameter.key]" type="text" :minlength="parameter.minLength" :maxlength="parameter.maxLength" :required="parameter.required" :placeholder="parameter.type === 'secret' ? t('Référence opaque du secret, jamais sa valeur') : ''" />
            <small v-if="parameterErrorMessage(parameter.key)" class="parameter-error" role="alert">{{ parameterErrorMessage(parameter.key) }}</small>
          </label>
        </div>
        <button class="primary-button" type="submit" :disabled="creating || parameterErrors.length > 0 || customResourceErrors.length > 0">{{ t(creating ? 'Collecte en cours…' : 'Créer la prévisualisation') }}</button>
      </form>
      <div v-if="batchResults.length" class="batch-results">
        <h3>{{ t('Résultats du lot') }}</h3>
        <ul><li v-for="result in batchResults" :key="result.index">
          <strong>{{ t('Cible') }} {{ result.guestId ?? result.index + 1 }} · {{ result.node ?? '' }}:</strong> {{ result.status }}
          <span v-if="result.planStatus"> · {{ statusLabel(result.planStatus) }}</span>
          <small v-if="result.blockers?.length"> · {{ t('Bloqueurs') }}: {{ result.blockers.join(', ') }}</small>
          <small v-if="result.unknowns?.length"> · {{ t('Inconnus') }}: {{ result.unknowns.join(', ') }}</small>
          <small v-if="result.error"> · {{ result.error }}</small>
          <button v-if="result.planId" class="text-button" type="button" @click="openBatchResult(result.planId)">{{ t('Ouvrir le plan') }}</button>
        </li></ul>
      </div>
    </section>
    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('PRÉVISUALISATIONS') }}</p><h2>{{ plans.length }}</h2></div>
        <button class="primary-button" type="button" :disabled="loading" @click="load">{{ t(loading ? 'Chargement…' : 'Actualiser') }}</button>
      </div>
      <p v-if="loading" class="muted" role="status">{{ t('Chargement…') }}</p>
      <div v-else-if="plans.length" class="plan-list">
        <button v-for="plan in plans" :key="plan._id" class="plan-row" type="button" @click="openPlan(plan)">
          <span>
            <strong>{{ plan.preview.template.appId }} · {{ plan.preview.template.version }}</strong>
            <small>{{ plan.preview.target.serverId }} / {{ plan.preview.target.node }} · {{ plan.preview.target.guestType.toUpperCase() }} {{ plan.preview.target.guestId }}</small>
          </span>
          <span class="plan-status" :class="'status-' + plan.status">{{ statusLabel(plan.status) }}</span>
        </button>
      </div>
      <p v-else class="muted">{{ t('Aucune prévisualisation enregistrée.') }}</p>
    </section>

    <section v-if="selected" class="panel plan-detail">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('DOSSIER DE PRÉVISUALISATION') }}</p><h2>{{ selected.preview.template.appId }} · {{ selected.preview.template.version }}</h2></div>
        <button class="text-button" type="button" @click="selected = null">{{ t('Fermer') }}</button>
      </div>
      <p v-if="detailLoading" class="muted" role="status">{{ t('Chargement…') }}</p>
      <template v-else>
        <p><strong>{{ statusLabel(selected.status) }}</strong> · {{ t('Expire le') }} {{ new Date(selected.expiresAt).toLocaleString() }}</p>
        <p v-if="selected.approvedAt" class="muted">{{ t('Approuvé le') }} {{ new Date(selected.approvedAt).toLocaleString() }} · {{ t('Empreinte approuvée') }} {{ selected.approvedDigest }}</p>
        <p v-if="selected.revokedAt" class="muted">{{ t('Approbation révoquée le') }} {{ new Date(selected.revokedAt).toLocaleString() }} · {{ t('Empreinte révoquée') }} {{ selected.revokedDigest }}</p>
        <p class="muted">{{ t('Empreinte du plan') }}: {{ selected.planDigest }}</p>
        <p>{{ t('Profil de ressources') }}: <strong>{{ selected.preview.desired.resourceProfile ?? 'minimal' }}</strong> · {{ selected.preview.desired.allocatedResources?.vcpu ?? selected.preview.desired.resources.minimum.vcpu }} vCPU · {{ selected.preview.desired.allocatedResources?.memoryMiB ?? selected.preview.desired.resources.minimum.memoryMiB }} MiB · {{ selected.preview.desired.allocatedResources?.diskGiB ?? selected.preview.desired.resources.minimum.diskGiB }} GiB</p>
        <section v-if="auth.user?.role === 'admin' && selected.status === 'preview' && selected.preview.readyForReview" class="approval-panel">
          <h3>{{ t('Approbation administrateur') }}</h3>
          <p class="muted">{{ t('ProxUI recalcule les preuves depuis Proxmox avant d’enregistrer l’approbation. Cette étape ne lance aucune installation.') }}</p>
          <label>{{ t('Saisir la confirmation exacte') }}: <strong>APPROVE {{ selected.planDigest }}</strong>
            <input v-model="approvalConfirmation" autocomplete="off" spellcheck="false" />
          </label>
          <button class="primary-button" type="button" :disabled="approvalConfirmation !== 'APPROVE ' + selected.planDigest" @click="approveSelected">{{ t('Revalider et approuver') }}</button>
        </section>
        <section v-if="auth.user?.role === 'admin' && selected.status === 'approved'" class="approval-panel revocation-panel">
          <h3>{{ t('Révoquer l’approbation') }}</h3>
          <p class="muted">{{ t('L’approbation ne lance aucune installation. La révocation ferme cette autorisation de revue avant toute évolution future.') }}</p>
          <label>{{ t('Saisir la confirmation exacte') }}: <strong>REVOKE {{ selected.planDigest }}</strong>
            <input v-model="revocationConfirmation" autocomplete="off" spellcheck="false" />
          </label>
          <button class="text-button" type="button" :disabled="revocationConfirmation !== 'REVOKE ' + selected.planDigest" @click="revokeSelected">{{ t('Révoquer l’approbation') }}</button>
        </section>
        <section class="state-comparison">
          <h3>{{ t('État souhaité / état observé') }}</h3>
          <div class="state-grid">
            <article><strong>{{ t("Architecture") }}</strong><span>{{ selected.preview.desired.architecture }} → {{ selected.preview.observed.architecture ?? t("Inconnue") }}</span></article>
            <article><strong>{{ t("CPU") }}</strong><span>{{ selected.preview.desired.resources.minimum.vcpu }} vCPU minimum / {{ selected.preview.desired.resources.recommended.vcpu }} recommandés → {{ selected.preview.observed.availableVcpu ?? t("Inconnu") }} disponibles</span></article>
            <article><strong>{{ t("Mémoire") }}</strong><span>{{ selected.preview.desired.resources.minimum.memoryMiB }} MiB minimum → {{ selected.preview.observed.availableMemoryMiB ?? t("Inconnue") }} MiB libres</span></article>
            <article><strong>{{ t("Disque") }}</strong><span>{{ selected.preview.desired.disk.storageClass }} · {{ selected.preview.desired.disk.sizeGiB }} GiB</span><small v-for="storage in selected.preview.observed.storageClasses ?? []" :key="storage.id">{{ storage.id }} · {{ storage.availableGiB }} GiB {{ t("disponibles") }}</small></article>
            <article><strong>{{ t("Réseau") }}</strong><span>{{ selected.preview.desired.network.bridge }}<span v-if="selected.preview.desired.network.vlanTag"> · VLAN {{ selected.preview.desired.network.vlanTag }}</span></span><small v-for="bridge in selected.preview.observed.bridges ?? []" :key="bridge.name">{{ bridge.name }} · VLAN-aware: {{ bridge.vlanAware === undefined ? t("Inconnu") : bridge.vlanAware ? t("Oui") : t("Non") }}</small></article>
            <article><strong>{{ t("ID invité") }}</strong><span>{{ selected.preview.observed.guestIdAvailable === null ? t("Disponibilité inconnue") : selected.preview.observed.guestIdAvailable ? t("Disponible") : t("Déjà utilisé") }}</span></article>
            <article><strong>{{ t("Sauvegardes") }}</strong><span>{{ t(selected.preview.observed.backupPolicyStatus) }}</span></article>
          </div>
          <div v-if="selected.preview.desired.ports.length" class="desired-list"><strong>{{ t("Ports déclarés") }}</strong><span v-for="port in selected.preview.desired.ports" :key="port.name">{{ port.name }} · {{ port.protocol }} {{ port.guestPort }}<span v-if="port.hostPort"> → {{ port.hostPort }}</span></span></div>
          <div v-if="selected.preview.desired.volumes.length" class="desired-list"><strong>{{ t("Volumes déclarés") }}</strong><span v-for="volume in selected.preview.desired.volumes" :key="volume.name">{{ volume.name }} · {{ volume.storageClass }} · {{ volume.sizeGiB }} GiB · {{ volume.mountPath }}</span></div>
        </section>
        <section v-if="selected.preview.dependencyGraph?.nodes.length" class="dependency-graph">
          <h3>{{ t('Graphe des dépendances') }}</h3>
          <ul>
            <li v-for="node in selected.preview.dependencyGraph.nodes" :key="node">
              <strong>{{ node }}</strong>
              <span v-if="dependencyGraphDependencies(node).length"> → {{ dependencyGraphDependencies(node).join(', ') }}</span>
            </li>
          </ul>
          <p v-if="selected.preview.dependencyGraph.truncated" class="muted">{{ t('Graphe tronqué à la limite d’affichage ; l’ordre complet reste conservé.') }}</p>
        </section>
        <section v-if="selected.preview.integrationEvidence" class="integration-evidence">
          <h3>{{ t('Preuves d’intégration DNS / TLS') }}</h3>
          <div class="state-grid">
            <article>
              <strong>{{ t('DNS') }} · {{ t(integrationCheckState('dns-evidence')) }}</strong>
              <p v-if="!selected.preview.integrationEvidence.dns?.records.length" class="muted">{{ t('Aucune preuve DNS enregistrée.') }}</p>
              <small v-for="record in selected.preview.integrationEvidence.dns?.records ?? []" :key="record.hostname + ':' + record.recordType">
                {{ record.hostname }} · {{ record.recordType }} · {{ t(record.state) }} · {{ record.observedValues.join(', ') || t('Aucune réponse') }} · TTL {{ record.minimumTtlSeconds ?? '—' }} s
              </small>
              <small v-if="selected.preview.integrationEvidence.dns?.observedAt">{{ t('Observé le') }} {{ new Date(selected.preview.integrationEvidence.dns.observedAt).toLocaleString() }}</small>
            </article>
            <article>
              <strong>{{ t('TLS') }} · {{ t(integrationCheckState('tls-evidence')) }}</strong>
              <p v-if="!selected.preview.integrationEvidence.tls.records.length" class="muted">{{ t('Aucune preuve TLS enregistrée.') }}</p>
              <small v-for="record in selected.preview.integrationEvidence.tls.records" :key="record.hostname + ':' + (record.address ?? 'none')">
                {{ record.hostname }} · {{ t(record.state) }} · {{ record.address ?? t('Adresse inconnue') }} · {{ record.protocol ?? t('Protocole inconnu') }} · {{ t('Certificat jusqu’au') }} {{ record.validTo ?? '—' }} · {{ t(record.reason) }}
              </small>
              <small>{{ t('Observé le') }} {{ new Date(selected.preview.integrationEvidence.tls.observedAt).toLocaleString() }}</small>
            </article>
          </div>
          <p class="muted">{{ t('Ces contrôles sont des observations ponctuelles en lecture seule. Les endpoints multi-IP peuvent nécessiter des vérifications complémentaires.') }}</p>
        </section>
        <div class="export-actions">
          <button class="text-button" type="button" @click="download('json')">{{ t('Exporter JSON') }}</button>
          <button class="text-button" type="button" @click="download('markdown')">{{ t('Exporter Markdown') }}</button>
        </div>
        <section class="timeline-section">
          <h3>{{ t('Historique des événements') }}</h3>
          <ol v-if="timeline.length" class="timeline-list">
            <li v-for="event in timeline" :key="event._id">
              <strong>{{ eventLabel(event.type) }}</strong>
              <time :datetime="event.occurredAt">{{ new Date(event.occurredAt).toLocaleString() }}</time>
              <small v-if="event.staleReasons.length">{{ t('Motifs') }}: {{ event.staleReasons.join(', ') }}</small>
            </li>
          </ol>
          <p v-else class="muted">{{ t('Aucun événement enregistré.') }}</p>
        </section>
        <section v-if="selected.preview.dependencyOrder.length" class="dependency-order">
          <h3>{{ t('Ordre de résolution des dépendances') }}</h3>
          <p class="muted">{{ t('Chemin déterministe calculé à partir du graphe de dépendances déclaré. Il décrit l’ordre requis, sans lancer d’installation.') }}</p>
          <ol class="dependency-flow" :aria-label="t('Ordre de résolution des dépendances')">
            <li v-for="(dependency, index) in selected.preview.dependencyOrder" :key="dependency">
              <span class="dependency-step">{{ index + 1 }}</span>
              <strong>{{ dependency }}</strong>
            </li>
          </ol>
        </section>
        <div class="check-list">
          <div v-for="check in selected.preview.checks" :key="check.code" class="check-row">
            <strong>{{ check.code }}</strong>
            <span :class="'check-' + check.state">{{ t(check.state) }}</span>
            <p>{{ check.summary }}</p>
          </div>
        </div>
        <div class="plan-detail-grid">
          <div><h3>{{ t('Effets prévus') }}</h3><ul><li v-for="item in selected.preview.effects" :key="item">{{ item }}</li></ul></div>
          <div><h3>{{ t('Risques') }}</h3><ul><li v-for="item in selected.preview.risks" :key="item">{{ item }}</li></ul></div>
          <div><h3>{{ t('Retour arrière') }}</h3><ul><li v-for="item in selected.preview.rollback" :key="item">{{ item }}</li></ul></div>
        </div>
        <p class="hint">{{ t('Cette page est consultative. Une prévisualisation fraîche ne vaut pas approbation et ne déclenche aucune opération.') }}</p>
      </template>
    </section>
  </main>
</template>

<style scoped>
.preview-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:.8rem;align-items:end}
.preview-form label{display:grid;gap:.35rem}
.preview-form .batch-targets{grid-column:1/-1}
.preview-form .batch-stop{display:flex;align-items:center;gap:.5rem;grid-column:1/-1}
.preview-form .batch-stop input{width:auto}
.batch-results{margin-top:1rem}
.batch-results ul{display:grid;gap:.4rem;padding-left:1.2rem}
.parameter-fields{grid-column:1/-1;display:grid;gap:.65rem}
.parameter-field{display:grid;gap:.35rem}
.parameter-field span{display:grid;gap:.2rem}
.parameter-field small{color:var(--text-color-secondary)}
.parameter-field .parameter-error{color:var(--danger-color,#dc2626)}
.preview-form input,.preview-form select{width:100%;min-width:0;padding:.65rem;border:1px solid var(--surface-border);border-radius:.5rem;background:var(--surface-ground);color:var(--text-color)}
.plan-list{display:grid}
.plan-row{display:flex;justify-content:space-between;align-items:center;gap:1rem;width:100%;padding:.9rem 0;text-align:left;border:0;border-bottom:1px solid var(--surface-border);background:transparent;color:var(--text-color);cursor:pointer}
.plan-row span:first-child{display:grid;gap:.3rem}
.plan-row small,.muted{color:var(--text-color-secondary);overflow-wrap:anywhere}
.plan-status,.check-passed{color:var(--success-color,#15803d)}
.status-blocked,.check-blocked{color:var(--danger-color,#dc2626)}
.status-invalidated,.status-expired,.check-unknown{color:var(--warning-color,#d97706)}
.plan-detail{margin-top:1rem}
.approval-panel{display:grid;gap:.65rem;margin:1rem 0;padding:1rem;border:1px solid var(--surface-border);border-radius:.6rem}
.approval-panel label{display:grid;gap:.35rem}
.approval-panel input{padding:.65rem;border:1px solid var(--surface-border);border-radius:.5rem;background:var(--surface-ground);color:var(--text-color);font-family:monospace}
.export-actions{display:flex;flex-wrap:wrap;gap:.6rem;margin:.75rem 0}
.dependency-order{margin:1rem 0}
.dependency-flow{display:flex;flex-wrap:wrap;align-items:stretch;gap:.55rem;list-style:none;padding:0;margin:.65rem 0}
.dependency-flow li{display:flex;align-items:center;gap:.5rem;min-width:0;padding:.6rem .75rem;border:1px solid var(--surface-border);border-radius:.55rem;background:var(--surface-ground)}
.dependency-flow li:not(:last-child)::after{content:'→';margin-left:.15rem;color:var(--text-color-secondary);font-weight:700}
.dependency-flow li strong{overflow-wrap:anywhere}
.dependency-step{display:inline-grid;place-items:center;flex:0 0 1.5rem;width:1.5rem;height:1.5rem;border-radius:50%;background:var(--surface-border);font-size:.8rem;font-weight:700}

.state-comparison{margin:1rem 0}
.state-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:.65rem}
.state-grid article{display:grid;gap:.3rem;padding:.75rem;border:1px solid var(--surface-border);border-radius:.5rem}
.state-grid small,.desired-list span{color:var(--text-color-secondary);overflow-wrap:anywhere}
.desired-list{display:grid;gap:.3rem;margin-top:.75rem}
.timeline-section{margin:1rem 0}
.timeline-list{display:grid;gap:.6rem;padding-left:1.3rem}
.timeline-list li{display:grid;gap:.2rem}
.timeline-list time,.timeline-list small{color:var(--text-color-secondary)}
.check-list{display:grid;gap:.5rem}
.check-row{display:grid;grid-template-columns:minmax(100px,160px) minmax(80px,120px) 1fr;gap:.5rem;align-items:start;padding:.6rem 0;border-bottom:1px solid var(--surface-border)}
.check-row p{margin:0;color:var(--text-color-secondary)}
.plan-detail-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1rem;margin-top:1rem}
.plan-detail-grid ul{padding-left:1.2rem}
@media(max-width:640px){.check-row{grid-template-columns:1fr}.plan-row{align-items:flex-start;flex-direction:column}}
</style>
