import { Router } from 'express'
import argon2 from 'argon2'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { env } from '../config/env.js'
import { User } from '../models/User.js'
import { requireAuth } from '../middleware/require-auth.js'
import { asyncHandler } from '../middleware/async-handler.js'
import { noStore } from '../middleware/no-store.js'
import { recordAuditEvent } from '../services/audit/record.js'

export const authRouter = Router()
authRouter.use(noStore)

const credentialsSchema = z.object({
  email: z.string().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
}).strict()

const dummyPasswordHash = argon2.hash('ProxOS login timing equalization; this is not a valid account credential.', { type: argon2.argon2id })

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de tentatives. Réessaie dans quelques minutes.' },
})

authRouter.get('/setup-status', asyncHandler(async (_req, res) => {
  const setupRequired = !(await User.exists({}))
  res.setHeader('Cache-Control', 'no-store')
  res.json({
    setupRequired,
    bootstrapEnabled: env.BOOTSTRAP_ADMIN_ENABLED,
  })
}))

authRouter.post('/bootstrap', authLimiter, asyncHandler(async (req, res) => {
  if (!env.BOOTSTRAP_ADMIN_ENABLED) {
    res.status(404).json({ error: 'Initialisation administrateur désactivée.' })
    return
  }

  const parsed = credentialsSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Email invalide ou mot de passe trop court (12 caractères minimum).' })
    return
  }

  try {
    await User.init()
    const existing = await User.findOne().select('_id').lean()
    if (existing) {
      res.status(409).json({ error: 'Un compte existe déjà. Initialisation impossible.' })
      return
    }

    const passwordHash = await argon2.hash(parsed.data.password, { type: argon2.argon2id })
    const user = await User.create({
      email: parsed.data.email,
      passwordHash,
      role: 'admin',
      isInitialAdmin: true,
    })
    await new Promise<void>((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()))
    req.session.userId = user.id
    req.session.sessionVersion = user.sessionVersion
    await recordAuditEvent(req, { action: 'auth.login', targetType: 'session', targetId: user.id, targetLabel: user.email, details: { method: 'bootstrap' } })
    res.status(201).json({ user: { id: user.id, email: user.email, role: user.role } })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
      res.status(409).json({ error: 'Un compte existe déjà ou cet email est déjà utilisé.' })
      return
    }
    res.status(500).json({ error: 'Impossible de créer le compte administrateur.' })
  }
}))

authRouter.post('/login', authLimiter, asyncHandler(async (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Identifiants invalides.' })
    return
  }

  try {
    const user = await User.findOne({ email: parsed.data.email }).select('+passwordHash')
    // Always perform an Argon2id verification so unknown emails do not skip the expensive password check.
    const fallbackHash = await dummyPasswordHash
    const valid = await argon2.verify(user?.passwordHash ?? fallbackHash, parsed.data.password)
    if (!user || !valid || user.deletionPendingAt) {
      res.status(401).json({ error: 'Email ou mot de passe incorrect.' })
      return
    }

    await new Promise<void>((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()))
    req.session.userId = user.id
    req.session.sessionVersion = user.sessionVersion
    await recordAuditEvent(req, { action: 'auth.login', targetType: 'session', targetId: user.id, targetLabel: user.email, details: { method: 'password' } })
    res.json({ user: { id: user.id, email: user.email, role: user.role } })
  } catch {
    res.status(500).json({ error: 'Connexion impossible.' })
  }
}))

authRouter.get('/me', requireAuth, asyncHandler(async (req, res) => {
  const user = await User.findById(req.session.userId).select('email role').exec()
  if (!user) {
    req.session.destroy(() => undefined)
    res.status(401).json({ error: 'Session invalide.' })
    return
  }
  res.json({ user: { id: String(user._id), email: user.email, role: user.role } })
}))

authRouter.post('/logout', requireAuth, asyncHandler(async (req, res) => {
  await recordAuditEvent(req, { action: 'auth.logout', targetType: 'session', targetId: req.session.userId })
  await new Promise<void>((resolve, reject) => req.session.destroy((error) => error ? reject(error) : resolve()))
  res.clearCookie('proxos.sid', { httpOnly: true, sameSite: 'strict', secure: env.NODE_ENV === 'production', path: '/' })
  res.status(204).end()
}))
