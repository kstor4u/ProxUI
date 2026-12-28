import { createServer } from 'node:http'
import { Server } from 'socket.io'
import { app, sessionMiddleware } from './app.js'
import { env } from './config/env.js'
import { connectDatabase } from './config/database.js'
import { runDatabaseMigrations } from './config/migrations.js'
import { getSocketUserId, hasActiveSocketUser } from './socket/auth.js'
import { User } from './models/User.js'
import { logSafeError } from './middleware/safe-error-log.js'
import { startTelegramBot } from './services/telegram/bot.js'

const httpServer = createServer(app)
const allowedFrontendOrigins = new Set([env.FRONTEND_ORIGIN, ...(env.FRONTEND_ORIGINS ?? [])])
const io = new Server(httpServer, {
  cors: { origin: [...allowedFrontendOrigins], credentials: true },
  allowRequest: (request, callback) => {
    const origin = request.headers.origin
    callback(null, typeof origin === 'string' && allowedFrontendOrigins.has(origin))
  },
})

// Reuse the exact Express session middleware and MongoDB session store.
io.engine.use(sessionMiddleware)

// Authenticate every Socket.IO namespace connection before it is accepted.
io.use(async (socket, next) => {
  const request = socket.request as typeof socket.request & {
    session?: { userId?: string; sessionVersion?: number }
  }
  const userId = getSocketUserId(request.session)
  if (!userId) {
    next(new Error('Authentification requise.'))
    return
  }

  try {
    const sessionVersion = request.session?.sessionVersion ?? 0
    if (!await hasActiveSocketUser(userId, sessionVersion, async (id) => {
      const user = await User.findById(id).select('sessionVersion deletionPendingAt').lean().exec()
      return user ? { sessionVersion: user.sessionVersion, deletionPendingAt: user.deletionPendingAt } : null
    })) {
      next(new Error('Session invalide.'))
      return
    }
    socket.data.userId = userId
    socket.data.sessionVersion = sessionVersion
    next()
  } catch {
    next(new Error('Authentification indisponible.'))
  }
})

io.on('connection', (socket) => {
  const userId = socket.data.userId as string
  const sessionVersion = socket.data.sessionVersion as number
  // Re-check account and session version before every client event. This revokes
  // already-open sockets after account deletion or a role change.
  socket.use(async (_packet, next) => {
    try {
      if (!await hasActiveSocketUser(userId, sessionVersion, async (id) => {
        const user = await User.findById(id).select('sessionVersion deletionPendingAt').lean().exec()
        return user ? { sessionVersion: user.sessionVersion, deletionPendingAt: user.deletionPendingAt } : null
      })) {
        socket.disconnect(true)
        next(new Error('Session invalide.'))
        return
      }
      next()
    } catch {
      next(new Error('Authentification indisponible.'))
    }
  })
  // Private room: future user-scoped events must target this room, never io.emit().
  socket.join(`user:${userId}`)
  socket.emit('system:ready', { connected: true })
})

connectDatabase()
  .then(async () => {
    await runDatabaseMigrations()
    startTelegramBot()
    httpServer.listen(env.PORT, () => {
      console.log(`ProxOS API listening on port ${env.PORT}`)
    })
  })
  .catch((error: unknown) => {
    logSafeError('Unable to connect to MongoDB. API startup aborted.', error)
    process.exit(1)
  })
