<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { useI18n } from '../i18n'
import LocaleSwitcher from './LocaleSwitcher.vue'

const { t } = useI18n()
const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const open = ref(false)
watch(() => route.path, () => { open.value = false })

const links = computed(() => [
  { to: '/', label: 'Tableau de bord' },
  { to: '/infrastructure', label: 'Stockage & réseau' },
  { to: '/his', label: 'Services HIS' },
  { to: '/maintenance', label: 'Maintenance' },
  { to: '/attention', label: 'Centre d’attention' },
  { to: '/catalog', label: 'Catalogue applicatif' },
  { to: '/catalog/deployments', label: 'Déploiements' },
  { to: '/notifications', label: 'Notifications' },
  ...(auth.user?.role === 'admin' ? [
    { to: '/catalog/secrets', label: 'Secrets applicatifs' },
    { to: '/users', label: 'Utilisateurs' },
    { to: '/audit', label: 'Journal d’audit' },
  ] : []),
])

async function logout() {
  try { await auth.logout() } finally { await router.replace('/login') }
}
</script>

<template>
  <nav class="app-nav" :aria-label="t('Navigation principale')">
    <button class="app-nav-toggle" type="button" :aria-expanded="open" @click="open = !open">☰ {{ t('Menu') }}</button>
    <div class="app-nav-links" :class="{ open }">
      <RouterLink v-for="link in links" :key="link.to" :to="link.to" exact-active-class="active">{{ t(link.label) }}</RouterLink>
    </div>
    <div class="app-nav-user">
      <span class="role-label">{{ t(auth.user?.role === 'admin' ? 'Administrateur' : 'Utilisateur') }}</span>
      <LocaleSwitcher />
      <button class="text-button" type="button" @click="logout">{{ t('Déconnexion') }}</button>
    </div>
  </nav>
</template>

<style scoped>
.app-nav{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.75rem;width:min(1120px,calc(100% - 40px));margin:0 auto;padding:16px 0;border-bottom:1px solid #1e293b}
.app-nav-links{display:flex;flex-wrap:wrap;gap:.25rem;flex:1}
.app-nav-links a{color:#93c5fd;text-decoration:none;padding:.4rem .65rem;border-radius:8px;font-size:.9rem}
.app-nav-links a:hover{color:#bfdbfe;background:#14213a}
.app-nav-links a.active{color:#fff;background:#1e3a8a}
.app-nav-user{display:flex;align-items:center;gap:.75rem}
.app-nav-toggle{display:none;border:1px solid #334155;border-radius:8px;background:transparent;color:#93c5fd;padding:.45rem .75rem;cursor:pointer}
@media(max-width:760px){.app-nav-toggle{display:block}.app-nav-links{display:none;order:3;flex:none;width:100%;flex-direction:column}.app-nav-links.open{display:flex}}
</style>
