import 'dotenv/config'
import { z } from 'zod'
import { isValidIpv4Cidr } from '../services/proxmox/target.js'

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

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  MONGODB_URI: z.string().default('mongodb://localhost:27017/proxos'),
  FRONTEND_ORIGIN: z.string().url().default('http://localhost:5173'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must contain at least 32 characters.'),
  // Rolling sessions are deliberately capped at seven days.
  SESSION_MAX_AGE_MS: z.coerce.number().int().positive().max(MAX_SESSION_AGE_MS).default(86_400_000),
  BOOTSTRAP_ADMIN_ENABLED: z.string().default('false').transform((value) => value === 'true'),
  PROXMOX_TEST_ENDPOINT_ENABLED: z.string().default('false').transform((value) => value === 'true'),
  TELEGRAM_BOT_TOKEN: z.string().default('').refine((value) => !value || /^[0-9]{6,}:[A-Za-z0-9_-]{20,}$/.test(value), 'TELEGRAM_BOT_TOKEN is invalid.'),
  TELEGRAM_USER_MAP: telegramUserMapSchema,
  PROXMOX_ALLOWED_CIDRS: z.string().default('').transform((value) =>
    value.split(',').map((cidr) => cidr.trim()).filter(Boolean),
  ).refine((cidrs) => cidrs.every(isValidIpv4Cidr), 'PROXMOX_ALLOWED_CIDRS must contain valid IPv4 CIDR ranges.'),
  HOST_NETWORK_SOCKET_PATH: z.string().max(100).default('').refine((value) => !value || value.startsWith('/') && !value.includes('\0'), 'HOST_NETWORK_SOCKET_PATH must be an absolute Unix socket path.'),
}).superRefine((value, context) => {
  const hasToken = value.TELEGRAM_BOT_TOKEN.length > 0
  const hasUsers = Object.keys(value.TELEGRAM_USER_MAP).length > 0
  if (hasToken !== hasUsers) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Configure both TELEGRAM_BOT_TOKEN and TELEGRAM_USER_MAP, or leave both empty.' })
})

export const env = envSchema.parse(process.env)
