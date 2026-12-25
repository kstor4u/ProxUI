<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { api, apiError } from '../services/api'
import { addApplicationCatalogFavorite, listApplicationCatalogEntries, listApplicationCatalogFavorites, removeApplicationCatalogFavorite, type ApplicationCatalogEntry, type ApplicationCatalogTrust } from '../services/applicationCatalog'
import { useI18n } from '../i18n'
import LocaleSwitcher from '../components/LocaleSwitcher.vue'

const { t } = useI18n()
const router = useRouter()
const auth = useAuthStore()
const entries = ref<ApplicationCatalogEntry[]>([])
const templates = ref<Array<{ templateId: string; appId: string; appVersion: string; specDigest: string; trustState: 'unverified' | 'trusted' | 'rejected' }>>([])
const total = ref(0)
const search = ref('')
const category = ref('')
const trustState = ref<ApplicationCatalogTrust | ''>('')
const offset = ref(0)
const limit = 30
const loading = ref(false)
const error = ref('')
const selected = ref<ApplicationCatalogEntry | null>(null)
const categories = ref<string[]>([])
const favorites = ref<Set<string>>(new Set())

function favoriteKey(entry: { appId: string; version: string }) { return entry.appId + '@' + entry.version }
function isFavorite(entry: { appId: string; version: string }) { return favorites.value.has(favoriteKey(entry)) }
async function toggleFavorite(entry: ApplicationCatalogEntry) {
  error.value = ''
  try {
    if (isFavorite(entry)) await removeApplicationCatalogFavorite(entry.appId, entry.version)
    else await addApplicationCatalogFavorite(entry.appId, entry.version)
    const next = new Set(favorites.value)
    if (next.has(favoriteKey(entry))) next.delete(favoriteKey(entry))
    else next.add(favoriteKey(entry))
    favorites.value = next
  } catch (cause) { error.value = apiError(cause, t('Impossible de modifier les favoris.')) }
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [result, favoriteRows] = await Promise.all([
      listApplicationCatalogEntries({
        q: search.value, category: category.value || undefined,
        trustState: trustState.value || undefined, limit, offset: offset.value,
      }),
      listApplicationCatalogFavorites(),
    ])
    favorites.value = new Set(favoriteRows.map(favoriteKey))
    entries.value = result.entries
    categories.value = result.categories
    const templateResult = await api.get<{ templates: typeof templates.value }>('/catalog/templates', { params: { limit: 100, offset: 0 } })
    templates.value = templateResult.data.templates
    total.value = result.total
    if (selected.value) selected.value = entries.value.find((entry) => entry.appId === selected.value?.appId && entry.version === selected.value?.version) ?? null
  } catch (cause) {
    error.value = apiError(cause, t('Impossible de charger le catalogue applicatif.'))
  } finally { loading.value = false }
}
async function decideTemplateTrust(template: typeof templates.value[number], decision: 'trust' | 'reject') {
  error.value = ''
  try {
    const response = await api.post<{ template: typeof template }>(
      '/catalog/templates/' + encodeURIComponent(template.templateId) + '/' + encodeURIComponent(template.appVersion) + '/trust',
      { decision, specDigest: template.specDigest },
    )
    templates.value = templates.value.map((item) => item.templateId === template.templateId && item.appVersion === template.appVersion ? response.data.template : item)
  } catch (cause) { error.value = apiError(cause, t('Impossible de modifier la confiance du template.')) }
}
function reset() {
  search.value = ''
  category.value = ''
  trustState.value = ''
  offset.value = 0
  void load()
}
function memoryLabel(value: number) {
  return value >= 1024 ? (value / 1024).toFixed(value % 1024 ? 1 : 0) + ' Gio' : value + ' Mio'
}
async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}
onMounted(load)
</script>

<template>
  <main class="dashboard catalog-view">
    <header class="topbar">
      <div>
        <p class="eyebrow">PROXOS / V0.9</p>
        <h1>{{ t('Catalogue applicatif') }}</h1>
        <p class="muted">{{ t('Découvre les applications, leurs besoins et leur provenance avant toute planification.') }}</p>
      </div>
      <div class="topbar-actions">
        <LocaleSwitcher />
        <button class="text-button" type="button" @click="router.push('/')">{{ t('Tableau de bord') }}</button>
        <button class="text-button" type="button" @click="router.push('/catalog/deployments')">{{ t('Déploiements') }}</button>
        <button class="text-button" type="button" @click="router.push('/his')">{{ t('Services HIS') }}</button>
        <button class="text-button" type="button" @click="logout">{{ t('Déconnexion') }}</button>
      </div>
    </header>

    <p v-if="error" class="notice error-notice" role="alert">{{ error }}</p>

    <section v-if="auth.user?.role === 'admin'" class="panel template-trust-panel">
      <div class="section-heading"><div><p class="eyebrow">{{ t('TEMPLATES DE DÉPLOIEMENT') }}</p><h2>{{ t('Validation des modèles') }}</h2></div></div>
      <p class="muted">{{ t('La validation est une décision explicite de confiance liée à l’empreinte exacte du template. Elle n’autorise pas l’exécution.') }}</p>
      <div v-if="templates.length" class="template-trust-list">
        <div v-for="template in templates" :key="template.templateId + '@' + template.appVersion" class="template-trust-row">
          <span><strong>{{ template.appId }} · {{ template.templateId }}</strong><small>v{{ template.appVersion }} · {{ template.specDigest.slice(0, 16) }}…</small></span>
          <span class="trust-state" :class="'trust-' + template.trustState">{{ t(template.trustState) }}</span>
          <span class="template-trust-actions">
            <button class="text-button" type="button" :disabled="template.trustState === 'trusted'" @click="decideTemplateTrust(template, 'trust')">{{ t('Faire confiance') }}</button>
            <button class="text-button" type="button" :disabled="template.trustState === 'rejected'" @click="decideTemplateTrust(template, 'reject')">{{ t('Rejeter') }}</button>
          </span>
        </div>
      </div>
      <p v-else class="muted">{{ t('Aucun template enregistré.') }}</p>
    </section>
    <section class="panel">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('DÉCOUVERTE') }}</p><h2>{{ total }} {{ t('application(s)') }}</h2></div>
        <button class="primary-button" type="button" :disabled="loading" @click="load">{{ t(loading ? 'Chargement…' : 'Actualiser') }}</button>
      </div>
      <div class="catalog-filters">
        <label class="search-field">{{ t('Recherche') }}
          <input v-model="search" type="search" maxlength="80" :placeholder="t('Nom, identifiant ou éditeur')" @keydown.enter="offset = 0; load()" />
        </label>
        <label>{{ t('Catégorie') }}
          <select v-model="category" @change="offset = 0; load()">
            <option value="">{{ t('Toutes') }}</option>
            <option v-for="item in categories" :key="item" :value="item">{{ item }}</option>
          </select>
        </label>
        <label>{{ t('Confiance') }}
          <select v-model="trustState" @change="offset = 0; load()">
            <option value="">{{ t('Toutes') }}</option>
            <option value="unverified">{{ t('Non vérifiée') }}</option>
            <option value="trusted">{{ t('Vérifiée') }}</option>
            <option value="rejected">{{ t('Rejetée') }}</option>
          </select>
        </label>
        <button class="text-button" type="button" @click="reset">{{ t('Réinitialiser') }}</button>
      </div>
      <p v-if="loading" class="muted" role="status">{{ t('Chargement…') }}</p>
      <div v-else-if="entries.length" class="catalog-grid">
        <button v-for="entry in entries" :key="entry.appId + '@' + entry.version" class="catalog-card" type="button" @click="selected = entry">
          <span class="catalog-card-top"><strong>{{ entry.displayName }}</strong><small>v{{ entry.version }}</small></span>
          <span class="muted">{{ entry.publisher }} · {{ entry.license }}</span>
          <span class="catalog-tags"><span v-for="tag in entry.categories" :key="tag">{{ tag }}</span></span>
          <span class="catalog-card-bottom">
            <span>{{ entry.guestTypes.join(' / ').toUpperCase() }}</span>
            <span v-if="isFavorite(entry)" class="favorite-indicator">★ {{ t('Favori') }}</span>
            <span class="trust-state" :class="'trust-' + entry.trustState">{{ t(entry.trustState) }}</span>
          </span>
        </button>
      </div>
      <p v-else-if="!loading" class="muted">{{ t('Aucune application trouvée. Les entrées non vérifiées restent consultables mais ne sont pas déployables.') }}</p>
      <div v-if="total > limit" class="catalog-pagination">
        <button class="text-button" :disabled="offset === 0 || loading" @click="offset = Math.max(0, offset - limit); load()">{{ t('← Précédent') }}</button>
        <span>{{ offset + 1 }}–{{ Math.min(offset + limit, total) }} / {{ total }}</span>
        <button class="text-button" :disabled="offset + limit >= total || loading" @click="offset += limit; load()">{{ t('Suivant →') }}</button>
      </div>
    </section>

    <section v-if="selected" class="panel catalog-detail">
      <div class="section-heading">
        <div><p class="eyebrow">{{ t('FICHE APPLICATION') }}</p><h2>{{ selected.displayName }} <small>v{{ selected.version }}</small></h2></div>
        <span class="template-trust-actions">
          <button class="text-button" type="button" @click="toggleFavorite(selected)">{{ t(isFavorite(selected) ? 'Retirer des favoris' : 'Ajouter aux favoris') }}</button>
          <button class="text-button" type="button" @click="selected = null">{{ t('Fermer') }}</button>
        </span>
      </div>
      <div class="catalog-detail-grid">
        <div><strong>{{ t('Éditeur') }}</strong><p>{{ selected.publisher }}</p></div>
        <div><strong>{{ t('Licence') }}</strong><p>{{ selected.license }}</p></div>
        <div><strong>{{ t('Architectures') }}</strong><p>{{ selected.architectures.join(', ') }}</p></div>
        <div><strong>{{ t('Types de guest') }}</strong><p>{{ selected.guestTypes.join(', ') }}</p></div>
        <div><strong>{{ t('Ressources minimales') }}</strong><p>{{ selected.resources.minimum.vcpu }} vCPU · {{ memoryLabel(selected.resources.minimum.memoryMiB) }} · {{ selected.resources.minimum.diskGiB }} Gio</p></div>
        <div><strong>{{ t('Ressources recommandées') }}</strong><p>{{ selected.resources.recommended.vcpu }} vCPU · {{ memoryLabel(selected.resources.recommended.memoryMiB) }} · {{ selected.resources.recommended.diskGiB }} Gio</p></div>
        <div><strong>{{ t('Proxmox') }}</strong><p>{{ selected.compatibility.minProxmoxVersion ?? '—' }} – {{ selected.compatibility.maxProxmoxVersionExclusive ?? '—' }}</p></div>
        <div><strong>{{ t('Dépendances') }}</strong><p>{{ selected.dependencies.length ? selected.dependencies.map((item) => item.appId + ' ' + item.versionConstraint).join(', ') : t('Aucune') }}</p></div>
        <div><strong>{{ t('Provenance') }}</strong><p>{{ selected.source.kind }} · {{ selected.source.locator }}</p></div>
        <div><strong>{{ t('Confiance') }}</strong><p>{{ t(selected.trustState) }} · SHA-256 {{ selected.definitionDigest.slice(0, 16) }}…</p></div>
      </div>
      <p class="hint">{{ t('Cette fiche est descriptive. La confiance et la compatibilité doivent être établies avant toute planification. Aucun déploiement n’est disponible.') }}</p>
      <a :href="selected.documentationUrl" target="_blank" rel="noopener noreferrer">{{ t('Documentation officielle') }}</a>
    </section>
  </main>
</template>

<style scoped>
.template-trust-list{display:grid;gap:.5rem}
.template-trust-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.75rem;padding:.75rem 0;border-bottom:1px solid var(--surface-border)}
.template-trust-row>span:first-child{display:grid;gap:.25rem}
.template-trust-row small{color:var(--text-color-secondary);overflow-wrap:anywhere}
.template-trust-actions{display:flex;gap:.5rem}
.catalog-filters{display:flex;flex-wrap:wrap;align-items:end;gap:.8rem;margin:1rem 0}
.catalog-filters label{display:grid;gap:.35rem;color:var(--text-color-secondary);font-size:.85rem}
.catalog-filters input,.catalog-filters select{min-width:150px;padding:.55rem .7rem;border:1px solid var(--surface-border);border-radius:8px;background:var(--surface-card);color:var(--text-color)}
.catalog-filters .search-field input{min-width:min(340px,70vw)}
.catalog-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:.8rem}
.catalog-card{display:grid;gap:.65rem;text-align:left;padding:1rem;border:1px solid var(--surface-border);border-radius:12px;background:var(--surface-card);color:var(--text-color);cursor:pointer}
.catalog-card:hover{border-color:var(--primary-color)}
.favorite-indicator{color:var(--primary-color);font-size:.8rem;font-weight:600}
.catalog-card-top,.catalog-card-bottom{display:flex;align-items:center;justify-content:space-between;gap:.6rem}
.catalog-card-top strong{font-size:1.02rem}
.catalog-card-top small,.muted{color:var(--text-color-secondary)}
.catalog-tags{display:flex;flex-wrap:wrap;gap:.35rem}
.catalog-tags span{font-size:.72rem;border:1px solid var(--surface-border);border-radius:999px;padding:.12rem .45rem}
.trust-state{font-size:.76rem}
.trust-unverified{color:var(--warning-color,#d97706)}
.trust-rejected{color:var(--danger-color,#dc2626)}
.catalog-pagination{display:flex;justify-content:center;align-items:center;gap:1rem;padding:1rem}
.catalog-detail{margin-top:1rem}
.catalog-detail-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1rem}
.catalog-detail-grid p{margin:.35rem 0 0;overflow-wrap:anywhere}
.catalog-detail a{display:inline-block;margin-top:.7rem}
</style>
