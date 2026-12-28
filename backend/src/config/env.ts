import 'dotenv/config'
import { createPublicKey } from 'node:crypto'
import { z } from 'zod'
import { isValidIpv4Cidr } from '../services/proxmox/target.js'
import { validateHisAgentBaseUrl } from '../services/his/target.js'

export const MAX_SESSION_AGE_MS = 7 * 24 * 60 * 60 * 1000

const telegramUserMapSchema = z.string().default('{}').transform((value, context) => {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'TELEGRAM_USER_MAP must be valid JSON.' })
    return {}
  }
  const result = z.record(z.string().regex(/^[0-9]{1,20}$/), z.string().email().max(254)).safeParse(parsed)
  if (!result.success) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'TELEGRAM_USER_MAP must map numeric Telegram IDs to ProxOS account emails.' })
    return {}
  }
  return result.data
})


const catalogTrustKeysSchema = z.string().default('{}').transform((value, context) => {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'PROXUI_CATALOG_TRUST_KEYS_JSON must be valid JSON.' })
    return {}
  }
  const result = z.record(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/), z.string().min(1).max(4096)).safeParse(parsed)
  if (!result.success) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'PROXUI_CATALOG_TRUST_KEYS_JSON must map key IDs to Ed25519 public keys.' })
    return {}
  }
  for (const publicKeyPem of Object.values(result.data)) {
    try {
      if (createPublicKey(publicKeyPem).asymmetricKeyType !== 'ed25519') {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'Catalog trust keys must use Ed25519.' })
      }
    } catch {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Catalog trust key is invalid.' })
    }
  }
  return result.data
})

const hisPreprodRunnerTrustKeysSchema = z.string().default('{}').transform((value, context) => {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'HIS_PREPROD_RUNNER_TRUST_KEYS_JSON must be valid JSON.' })
    return {}
  }
  const result = z.record(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/), z.string().min(1).max(4096)).safeParse(parsed)
  if (!result.success) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'HIS_PREPROD_RUNNER_TRUST_KEYS_JSON must map runner key IDs to Ed25519 public keys.' })
    return {}
  }
  for (const publicKeyPem of Object.values(result.data)) {
    try {
      if (createPublicKey(publicKeyPem).asymmetricKeyType !== 'ed25519') {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'HIS pre-production runner keys must use Ed25519.' })
      }
    } catch {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'HIS pre-production runner trust key is invalid.' })
    }
  }
  return result.data
})

const versionSourceAllowlistSchema = z.string().default('{}').transform((value, context) => {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'HIS_VERSION_SOURCE_ALLOWLIST_JSON must be valid JSON.' })
    return { githubRepositories: [], registryHosts: [], aptPackages: [], serviceIds: [] }
  }
  const result = z.object({
    githubRepositories: z.array(z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)).max(500).default([]),
    registryHosts: z.array(z.string().regex(/^[A-Za-z0-9.-]{1,253}$/)).max(100).default([]),
    aptPackages: z.array(z.string().regex(/^[a-z0-9][a-z0-9+.-]{0,127}$/)).max(500).default([]),
    serviceIds: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)).max(500).default([]),
  }).strict().safeParse(parsed)
  if (!result.success) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'HIS_VERSION_SOURCE_ALLOWLIST_JSON has an invalid shape or identifier.' })
    return { githubRepositories: [], registryHosts: [], aptPackages: [], serviceIds: [] }
  }
  return result.data
})

const encryptionKeyringSchema = z.string().default('{}').transform((value, context) => {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'PROXOS_ENCRYPTION_KEYRING_JSON must be valid JSON.' })
    return {}
  }
  const result = z.record(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/), z.string()).safeParse(parsed)
  if (!result.success) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'PROXOS_ENCRYPTION_KEYRING_JSON must map key IDs to base64-encoded 32-byte keys.' })
    return {}
  }
  for (const encoded of Object.values(result.data)) {
    if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded) || Buffer.from(encoded, 'base64').length !== 32 || Buffer.from(encoded, 'base64').toString('base64') !== encoded) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Every encryption key must decode to exactly 32 bytes.' })
    }
  }
  return result.data
})

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  MONGODB_URI: z.string().default('mongodb://localhost:27017/proxos'),
  FRONTEND_ORIGIN: z.string().url().default('http://localhost:5173'),
  FRONTEND_ORIGINS: z.string().default('').transform((value) => value.split(',').map((origin) => origin.trim()).filter(Boolean)).refine((origins) => origins.length <= 8 && origins.every((origin) => { try { return new URL(origin).origin === origin } catch { return false } }), 'FRONTEND_ORIGINS must contain up to eight exact origins.'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must contain at least 32 characters.'),
  PROXOS_ENCRYPTION_KEY: z.string().default('').refine((value) => !value || /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, 'base64').length === 32 && Buffer.from(value, 'base64').toString('base64') === value, 'PROXOS_ENCRYPTION_KEY must decode to 32 bytes.'),
  PROXOS_ENCRYPTION_KEYRING_JSON: encryptionKeyringSchema,
  PROXOS_ENCRYPTION_ACTIVE_KEY_ID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).default('legacy'),
  // Rolling sessions are deliberately capped at seven days.
  SESSION_MAX_AGE_MS: z.coerce.number().int().positive().max(MAX_SESSION_AGE_MS).default(86_400_000),
  BOOTSTRAP_ADMIN_ENABLED: z.string().default('false').transform((value) => value === 'true'),
  PROXMOX_TEST_ENDPOINT_ENABLED: z.string().default('false').transform((value) => value === 'true'),
  TELEGRAM_BOT_TOKEN: z.string().default('').refine((value) => !value || /^[0-9]{6,}:[A-Za-z0-9_-]{20,}$/.test(value), 'TELEGRAM_BOT_TOKEN is invalid.'),
  TELEGRAM_USER_MAP: telegramUserMapSchema,
  PROXUI_CATALOG_TRUST_KEYS_JSON: catalogTrustKeysSchema,
  HIS_PREPROD_RUNNER_TRUST_KEYS_JSON: hisPreprodRunnerTrustKeysSchema,
  HIS_VERSION_SOURCE_ALLOWLIST_JSON: versionSourceAllowlistSchema,
  PROXMOX_ALLOWED_CIDRS: z.string().default('').transform((value) =>
    value.split(',').map((cidr) => cidr.trim()).filter(Boolean),
  ).refine((cidrs) => cidrs.every(isValidIpv4Cidr), 'PROXMOX_ALLOWED_CIDRS must contain valid IPv4 CIDR ranges.'),
  HIS_AGENT_URL: z.string().max(512).default(''),
  HIS_AGENT_CA_FILE: z.string().max(512).default('').refine((value) => !value || value.startsWith('/') && !value.includes('\0'), 'HIS_AGENT_CA_FILE must be an absolute path.'),
  HIS_AGENT_CERT_FILE: z.string().max(512).default('').refine((value) => !value || value.startsWith('/') && !value.includes('\0'), 'HIS_AGENT_CERT_FILE must be an absolute path.'),
  HIS_AGENT_KEY_FILE: z.string().max(512).default('').refine((value) => !value || value.startsWith('/') && !value.includes('\0'), 'HIS_AGENT_KEY_FILE must be an absolute path.'),
  HIS_AGENT_ALLOWED_CIDRS: z.string().default('').transform((value) =>
    value.split(',').map((cidr) => cidr.trim()).filter(Boolean),
  ).refine((cidrs) => cidrs.every(isValidIpv4Cidr), 'HIS_AGENT_ALLOWED_CIDRS must contain valid IPv4 CIDR ranges.'),
  HIS_AGENT_V2_PREFLIGHT_ENABLED: z.string().default('false').transform((value) => value === 'true'),
  HIS_AGENT_V2_AUDIENCE: z.string().max(128).default(''),
  HIS_AGENT_V2_KEY_ID: z.string().max(64).default(''),
  HIS_AGENT_V2_SIGNING_KEY_FILE: z.string().max(512).default('').refine((value) => !value || value.startsWith('/') && !value.includes(String.fromCharCode(0)), 'HIS_AGENT_V2_SIGNING_KEY_FILE must be an absolute path.'),
  HOST_NETWORK_SOCKET_PATH: z.string().max(100).default('').refine((value) => !value || value.startsWith('/') && !value.includes('\0'), 'HOST_NETWORK_SOCKET_PATH must be an absolute Unix socket path.'),
<<<<<<< main
  PROXUI_GATEWAY_TOKEN: z.string().regex(/^(?:[a-f0-9]{64})?$/, 'PROXUI_GATEWAY_TOKEN must be 64 lowercase hexadecimal characters when configured.').default(''),
  PROXUI_REMOTE_ACCESS_DEFAULT: z.string().default('false').transform((value) => value === 'true'),
  WG_MANAGER_URL: z.string().default('').refine((value) => {
    if (!value) return true
    try {
      const url = new URL(value)
      const octets = url.hostname.split('.').map(Number)
      if (value !== url.origin || url.protocol !== 'https:' || url.port !== '8765' || url.pathname !== '/' || url.search || url.hash || url.username || url.password || octets.length !== 4 || octets.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false
      const [a, b] = octets
      return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168)
    } catch { return false }
  }, 'WG_MANAGER_URL must be an HTTPS private IPv4 address on port 8765.'),
  WG_MANAGER_TOKEN: z.string().regex(/^(?:[a-f0-9]{64})?$/, 'WG_MANAGER_TOKEN must be 64 lowercase hexadecimal characters when configured.').default(''),
  SSH_MANAGER_URL: z.string().default('').refine((value) => {
    if (!value) return true
    try { const url = new URL(value); const octets = url.hostname.split('.').map(Number); if (value !== url.origin || url.protocol !== 'https:' || url.port !== '8766' || url.pathname !== '/' || url.search || url.hash || url.username || url.password || octets.length !== 4 || octets.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false; const [a, b] = octets; return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168) } catch { return false }
  }, 'SSH_MANAGER_URL must be an HTTPS private IPv4 address on port 8766.'),
  SSH_MANAGER_TOKEN: z.string().regex(/^(?:[a-f0-9]{64})?$/, 'SSH_MANAGER_TOKEN must be 64 lowercase hexadecimal characters when configured.').default(''),
=======
  PROXUI_GATEWAY_TOKEN: z.string().regex(/^(?:[a-f0-9]{64})?$/, 'PROXUI_GATEWAY_TOKEN must be 64 lowercase hexadecimal characters when configured.').default(''),
  PROXUI_REMOTE_ACCESS_DEFAULT: z.string().default('false').transform((value) => value === 'true'),
>>>>>>> preprod
}).superRefine((value, context) => {
  const configuredKeys = { ...value.PROXOS_ENCRYPTION_KEYRING_JSON }
  if (value.PROXOS_ENCRYPTION_KEY) {
    if (configuredKeys.legacy && configuredKeys.legacy !== value.PROXOS_ENCRYPTION_KEY) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['PROXOS_ENCRYPTION_KEY'], message: 'PROXOS_ENCRYPTION_KEY conflicts with the legacy keyring entry.' })
    }
    configuredKeys.legacy ??= value.PROXOS_ENCRYPTION_KEY
  }
  if ((Object.keys(configuredKeys).length > 0 || value.NODE_ENV === 'production') && !configuredKeys[value.PROXOS_ENCRYPTION_ACTIVE_KEY_ID]) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['PROXOS_ENCRYPTION_ACTIVE_KEY_ID'], message: 'The active encryption key ID must exist in the configured keyring.' })
  }
  if (value.HIS_AGENT_V2_PREFLIGHT_ENABLED) {
    const required = [
      value.HIS_AGENT_URL,
      value.HIS_AGENT_CA_FILE,
      value.HIS_AGENT_CERT_FILE,
      value.HIS_AGENT_KEY_FILE,
      value.HIS_AGENT_ALLOWED_CIDRS.length > 0 ? 'configured' : '',
      value.HIS_AGENT_V2_AUDIENCE,
      value.HIS_AGENT_V2_KEY_ID,
      value.HIS_AGENT_V2_SIGNING_KEY_FILE,
    ]
    if (required.some((item) => !item)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['HIS_AGENT_V2_PREFLIGHT_ENABLED'], message: 'Le préflight V2 HIS exige mTLS, audience, key ID et clé de signature configurés.' })
    }
    if (value.HIS_AGENT_V2_AUDIENCE && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.HIS_AGENT_V2_AUDIENCE)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['HIS_AGENT_V2_AUDIENCE'], message: 'HIS_AGENT_V2_AUDIENCE invalide.' })
    }
    if (value.HIS_AGENT_V2_KEY_ID && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value.HIS_AGENT_V2_KEY_ID)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['HIS_AGENT_V2_KEY_ID'], message: 'HIS_AGENT_V2_KEY_ID invalide.' })
    }
  }

  if (Boolean(value.WG_MANAGER_URL) !== Boolean(value.WG_MANAGER_TOKEN)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['WG_MANAGER_URL'], message: 'WG_MANAGER_URL and WG_MANAGER_TOKEN must be configured together.' })
  if (Boolean(value.SSH_MANAGER_URL) !== Boolean(value.SSH_MANAGER_TOKEN)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['SSH_MANAGER_URL'], message: 'SSH_MANAGER_URL and SSH_MANAGER_TOKEN must be configured together.' })

  const hasToken = value.TELEGRAM_BOT_TOKEN.length > 0
  const hasUsers = Object.keys(value.TELEGRAM_USER_MAP).length > 0
  if (hasToken !== hasUsers) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Configure both TELEGRAM_BOT_TOKEN and TELEGRAM_USER_MAP, or leave both empty.' })

  const agentFields = [
    value.HIS_AGENT_CA_FILE, value.HIS_AGENT_CERT_FILE, value.HIS_AGENT_KEY_FILE,
    value.HIS_AGENT_ALLOWED_CIDRS.length > 0 ? 'configured' : '',
  ]
  if (value.HIS_AGENT_URL) {
    for (const [index, field] of agentFields.entries()) {
      if (!field) context.addIssue({ code: z.ZodIssueCode.custom, path: [['HIS_AGENT_CA_FILE', 'HIS_AGENT_CERT_FILE', 'HIS_AGENT_KEY_FILE', 'HIS_AGENT_ALLOWED_CIDRS'][index]], message: 'Tous les paramètres mTLS HIS sont obligatoires lorsque HIS_AGENT_URL est défini.' })
    }
    try {
      validateHisAgentBaseUrl(value.HIS_AGENT_URL, value.HIS_AGENT_ALLOWED_CIDRS)
    } catch (error) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['HIS_AGENT_URL'], message: error instanceof Error ? error.message : 'HIS_AGENT_URL invalide.' })
    }
  } else if (agentFields.some(Boolean)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['HIS_AGENT_URL'], message: 'HIS_AGENT_URL est requis lorsque des certificats ou CIDR HIS sont configurés.' })
  }
})

export const env = envSchema.parse(process.env)
