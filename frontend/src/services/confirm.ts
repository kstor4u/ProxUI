import { ref } from 'vue'

export type ConfirmRequest = { title: string; message: string; confirmLabel: string; danger: boolean }

export const pendingConfirm = ref<ConfirmRequest | null>(null)
let settle: ((accepted: boolean) => void) | null = null

/** Ask for an explicit confirmation. A second request while one is open is refused, never queued. */
export function confirmAction(request: Partial<ConfirmRequest> & { message: string }): Promise<boolean> {
  if (settle) return Promise.resolve(false)
  pendingConfirm.value = { title: 'Confirmation', confirmLabel: 'Confirmer', danger: false, ...request }
  return new Promise((resolve) => { settle = resolve })
}

export function answerConfirm(accepted: boolean): void {
  const resolve = settle
  settle = null
  pendingConfirm.value = null
  resolve?.(accepted)
}
