import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '../stores/auth'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'login', component: () => import('../views/LoginView.vue'), meta: { guestOnly: true } },
    { path: '/', name: 'dashboard', component: () => import('../views/DashboardView.vue'), meta: { requiresAuth: true } },
    { path: '/infrastructure', name: 'infrastructure', component: () => import('../views/InfrastructureView.vue'), meta: { requiresAuth: true } },
    { path: '/notifications', name: 'notifications', component: () => import('../views/NotificationsView.vue'), meta: { requiresAuth: true } },
    { path: '/users', name: 'users', component: () => import('../views/UsersView.vue'), meta: { requiresAuth: true, requiresAdmin: true } },
    { path: '/audit', name: 'audit', component: () => import('../views/AuditView.vue'), meta: { requiresAuth: true, requiresAdmin: true } },
    { path: '/his', name: 'his', component: () => import('../views/HisView.vue'), meta: { requiresAuth: true } },
    { path: '/catalog', name: 'catalog', component: () => import('../views/CatalogView.vue'), meta: { requiresAuth: true } },
    { path: '/catalog/secrets', name: 'catalog-secrets', component: () => import('../views/ApplicationSecretsView.vue'), meta: { requiresAuth: true, requiresAdmin: true } },
    { path: '/catalog/deployments', name: 'catalog-deployments', component: () => import('../views/ApplicationDeploymentsView.vue'), meta: { requiresAuth: true } },
    { path: '/attention', name: 'attention', component: () => import('../views/AttentionView.vue'), meta: { requiresAuth: true } },
    { path: '/maintenance', name: 'maintenance', component: () => import('../views/MaintenanceView.vue'), meta: { requiresAuth: true } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

router.beforeEach(async (to) => {
  const auth = useAuthStore()
  if (!auth.ready) await auth.loadSession()
  if (to.meta.requiresAuth && !auth.user) return { name: 'login' }
  if (to.meta.requiresAdmin && auth.user?.role !== 'admin') return { name: 'dashboard' }
  if (to.meta.guestOnly && auth.user) return { name: 'dashboard' }
})

export default router
