import axios, { type InternalAxiosRequestConfig } from 'axios'
import {
  isProxmoxMutationRequest,
  proxmoxMutationFingerprint,
  shouldRetainProxmoxMutationKey,
} from './proxmoxIdempotency.js'

type IdempotentRequestConfig = InternalAxiosRequestConfig & {
  __proxuiMutationStorageKey?: string
  __proxuiMutationFingerprint?: string
}

const memoryKeys = new Map<string, string>()

function readStoredKey(storageKey: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(storageKey) : memoryKeys.get(storageKey) ?? null
  } catch {
    return memoryKeys.get(storageKey) ?? null
  }
}

function writeStoredKey(storageKey: string, value: string): void {
  memoryKeys.set(storageKey, value)
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(storageKey, value)
  } catch {
    // In-memory retention still protects retries during the current page lifetime if persistent storage is unavailable.
  }
}

function clearStoredKey(storageKey: string): void {
  memoryKeys.delete(storageKey)
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(storageKey)
  } catch {
    // Ignore storage denial; the in-memory copy has still been cleared.
  }
}

function newOperationKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

export const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
  headers: { 'Content-Type': 'application/json', 'X-ProxOS-Request': '1' },
  timeout: 12000,
})

api.interceptors.request.use((config) => {
  if (!isProxmoxMutationRequest(config.method, config.url)) return config
  const fingerprint = proxmoxMutationFingerprint(config.method ?? 'POST', config.url ?? '', config.data)
  const storageKey = 'proxui:proxmox-mutation:' + fingerprint
  const key = readStoredKey(storageKey) ?? newOperationKey()
  writeStoredKey(storageKey, key)
  config.headers.set('Idempotency-Key', key)
  const tracked = config as IdempotentRequestConfig
  tracked.__proxuiMutationStorageKey = storageKey
  tracked.__proxuiMutationFingerprint = fingerprint
  return config
})

function settleMutationKey(config: unknown, status: number | undefined, data: unknown, hasResponse: boolean): void {
  if (!config || typeof config !== 'object') return
  const storageKey = (config as IdempotentRequestConfig).__proxuiMutationStorageKey
  if (!storageKey || shouldRetainProxmoxMutationKey(status, data, hasResponse)) return
  clearStoredKey(storageKey)
}

api.interceptors.response.use(
  (response) => {
    settleMutationKey(response.config, response.status, response.data, true)
    return response
  },
  (error: unknown) => {
    if (axios.isAxiosError(error)) {
      settleMutationKey(error.config, error.response?.status, error.response?.data, Boolean(error.response))
    }
    return Promise.reject(error)
  },
)

export function apiError(error: unknown, fallback: string): string {
  if (!axios.isAxiosError(error)) return fallback
  const response = error.response?.data as { error?: unknown; operationId?: unknown; state?: unknown } | undefined
  const message = typeof response?.error === 'string' ? response.error : fallback
  return response?.state === 'unknown' && typeof response.operationId === 'string'
    ? message + ' (opération ' + response.operationId + ')'
    : message
}
