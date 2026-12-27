<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { answerConfirm, pendingConfirm } from '../services/confirm'
import { useI18n } from '../i18n'

const { t } = useI18n()
const route = useRoute()
const dialog = ref<HTMLDialogElement | null>(null)

watch(pendingConfirm, async (request) => {
  await nextTick()
  if (request && dialog.value && !dialog.value.open) dialog.value.showModal()
  if (!request) dialog.value?.close()
})
// Leaving the page cancels the pending question.
watch(() => route.path, () => answerConfirm(false))
</script>

<template>
  <dialog ref="dialog" class="confirm-dialog" aria-labelledby="confirm-title" @cancel.prevent="answerConfirm(false)">
    <template v-if="pendingConfirm">
      <h2 id="confirm-title">{{ t(pendingConfirm.title) }}</h2>
      <p>{{ pendingConfirm.message }}</p>
      <div class="confirm-actions">
        <button class="text-button" type="button" autofocus @click="answerConfirm(false)">{{ t('Annuler') }}</button>
        <button :class="pendingConfirm.danger ? 'danger-button' : 'primary-button'" type="button" @click="answerConfirm(true)">{{ t(pendingConfirm.confirmLabel) }}</button>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
.confirm-dialog{width:min(460px,calc(100% - 32px));border:1px solid #334155;border-radius:14px;background:#0f1a2e;color:#e5e7eb;padding:1.5rem}
.confirm-dialog::backdrop{background:rgba(2,6,23,.7)}
.confirm-dialog h2{margin:0 0 .75rem;font-size:1.15rem}
.confirm-dialog p{line-height:1.6;overflow-wrap:anywhere}
.confirm-actions{display:flex;justify-content:flex-end;gap:1rem;margin-top:1.25rem}
</style>
