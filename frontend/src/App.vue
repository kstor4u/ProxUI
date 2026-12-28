<script setup lang="ts">
import { RouterView, useRoute } from 'vue-router'
import { useAuthStore } from './stores/auth'
import AppNav from './components/AppNav.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'

const route = useRoute()
const auth = useAuthStore()
</script>

<template>
  <div class="app-shell app-dark">
    <AppNav v-if="route.meta.requiresAuth && auth.user" />
    <RouterView />
    <ConfirmDialog />
  </div>
</template>
