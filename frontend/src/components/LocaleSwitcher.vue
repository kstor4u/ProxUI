<script setup lang="ts">
import { useI18n, type AppLocale } from '../i18n'
const { locale, setLocale, t } = useI18n()
function change(event: Event) {
  setLocale((event.target as HTMLSelectElement).value as AppLocale)
}
</script>

<template>
  <label class="locale-switcher">
    <span class="sr-only">{{ t('Langue') }}</span>
    <select :value="locale" :aria-label="t('Langue')" @change="change">
      <option value="fr">FR</option>
      <option value="en">EN</option>
    </select>
  </label>
</template>

<style scoped>
.locale-switcher select{border:1px solid #334155;border-radius:8px;padding:.45rem .55rem;background:#0b1525;color:#e5e7eb;cursor:pointer}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
</style>
