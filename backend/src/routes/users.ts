import { Router } from 'express'
import argon2 from 'argon2'
import { isValidObjectId } from 'mongoose'
import { z } from 'zod'
import { asyncHandler } from '../middleware/async-handler.js'
import { noStore } from '../middleware/no-store.js'
import { requireAdmin } from '../middleware/require-admin.js'
import { User } from '../models/User.js'
import { recordAuditEvent } from '../services/audit/record.js'
import { withAdminMutationLock } from '../services/security/admin-mutation-lock.js'
import { deleteOwnerScopedData } from '../services/delete-owner-scoped-data.js'

export const usersRouter = Router()
usersRouter.use(noStore)
usersRouter.use(requireAdmin)

const createUserSchema = z.object({
  email: z.string().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
  role: z.enum(['admin', 'user']).default('user'),
}).strict()

const roleSchema = z.object({ role: z.enum(['admin', 'user']) }).strict()

function publicUser(user: { _id: unknown; email: string; role: 'admin' | 'user'; createdAt?: Date; deletionPendingAt?: Date | null }) {
  return {
    id: String(user._id),
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
    deletionPendingAt: user.deletionPendingAt,
  }
}

usersRouter.get('/', asyncHandler(async (_req, res) => {
  const users = await User.find({})
    .select('email role createdAt deletionPendingAt')
    .sort({ createdAt: 1 })
    .lean()
  res.setHeader('Cache-Control', 'no-store')
  res.json({ users: users.map(publicUser) })
}))

usersRouter.post('/', asyncHandler(async (req, res) => {
  const parsed = createUserSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Email, mot de passe (12 caractères minimum) ou rôle invalide.' })
    return
  }

  const createUser = async () => {
    try {
      const passwordHash = await argon2.hash(parsed.data.password, { type: argon2.argon2id })
      const user = await User.create({
        email: parsed.data.email,
        passwordHash,
        role: parsed.data.role,
        isInitialAdmin: false,
      })
      await recordAuditEvent(req, { action: 'user.create', targetType: 'user', targetId: String(user._id), targetLabel: user.email, details: { role: user.role } })
      res.status(201).json({ user: publicUser(user) })
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
        res.status(409).json({ error: 'Cette adresse email est déjà utilisée.' })
        return
      }
      throw error
    }
  }

  if (parsed.data.role === 'admin') {
    await withAdminMutationLock(createUser)
  } else {
    await createUser()
  }
}))

usersRouter.patch('/:id/role', asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) {
    res.status(400).json({ error: 'Identifiant utilisateur invalide.' })
    return
  }
  const parsed = roleSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Rôle invalide.' })
    return
  }

  await withAdminMutationLock(async () => {
    const user = await User.findById(req.params.id)
    if (!user) {
      res.status(404).json({ error: 'Utilisateur introuvable.' })
      return
    }
    if (user.deletionPendingAt) {
      res.status(409).json({ error: 'Ce compte est en cours de suppression et ne peut plus être modifié.' })
      return
    }

    if (req.params.id === req.session.userId && user.role !== parsed.data.role) {
      res.status(409).json({ error: 'Tu ne peux pas modifier ton propre rôle.' })
      return
    }

    if (user.role === 'admin' && parsed.data.role === 'user') {
      const adminCount = await User.countDocuments({ role: 'admin' })
      if (adminCount <= 1) {
        res.status(409).json({ error: 'Impossible de rétrograder le dernier administrateur.' })
        return
      }
    }

    const previousRole = user.role
    if (previousRole !== parsed.data.role) {
      user.role = parsed.data.role
      user.sessionVersion += 1
      await user.save()
    }
    await recordAuditEvent(req, { action: 'user.role.update', targetType: 'user', targetId: String(user._id), targetLabel: user.email, details: { previousRole, newRole: user.role } })
    res.json({ user: publicUser(user) })
  })
}))

usersRouter.delete('/:id', asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) {
    res.status(400).json({ error: 'Identifiant utilisateur invalide.' })
    return
  }
  if (req.params.id === req.session.userId) {
    res.status(409).json({ error: 'Tu ne peux pas supprimer ton propre compte administrateur.' })
    return
  }

  await withAdminMutationLock(async () => {
    const user = await User.findById(req.params.id)
    if (!user) {
      res.status(404).json({ error: 'Utilisateur introuvable.' })
      return
    }

    if (user.role === 'admin') {
      const adminCount = await User.countDocuments({ role: 'admin' })
      if (adminCount <= 1) {
        res.status(409).json({ error: 'Impossible de supprimer le dernier administrateur.' })
        return
      }
    }

    if (!user.deletionPendingAt) {
      user.deletionPendingAt = new Date()
      user.sessionVersion += 1
      await user.save()
    }
    await deleteOwnerScopedData(String(user._id))
    await user.deleteOne()
    await recordAuditEvent(req, { action: 'user.delete', targetType: 'user', targetId: String(user._id), targetLabel: user.email, details: { role: user.role } })
    res.status(204).end()
  })
}))
