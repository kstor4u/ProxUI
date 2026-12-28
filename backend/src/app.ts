import cors from 'cors'
import express from 'express'
import helmet from 'helmet'
import session from 'express-session'
import MongoStore from 'connect-mongo'
import { env } from './config/env.js'
import { apiRouter } from './routes/index.js'
import { errorHandler } from './middleware/error-handler.js'
import { csrfProtection } from './middleware/csrf.js'
import { noStore } from './middleware/no-store.js'

export const app = express()
app.disable('x-powered-by')
app.set('trust proxy', env.NODE_ENV === 'production' ? 1 : false)
app.use(helmet())

// Apply no-store before CORS, body parsing, session and CSRF middleware. This
// also covers preflight responses and parser errors on malformed API requests.
app.use('/api', noStore)
const allowedFrontendOrigins = new Set([env.FRONTEND_ORIGIN, ...(env.FRONTEND_ORIGINS ?? [])])
app.use(cors({
  origin: (origin, callback) => callback(null, !origin || allowedFrontendOrigins.has(origin)),
  credentials: true,
}))
app.use(express.json({ limit: '1mb' }))

// Keep MongoDB's TTL cleanup aligned with the rolling browser-cookie lifetime.
export const sessionStore = MongoStore.create({
  mongoUrl: env.MONGODB_URI,
  collectionName: 'sessions',
  ttl: Math.ceil(env.SESSION_MAX_AGE_MS / 1000),
  autoRemove: 'native',
})

export const sessionMiddleware = session({
  name: 'proxos.sid',
  secret: env.SESSION_SECRET,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: env.SESSION_MAX_AGE_MS,
    path: '/',
  },
})
app.use(sessionMiddleware)

// Cookie-authenticated mutations require strict Origin + custom-header CSRF signals.
app.use(csrfProtection([...allowedFrontendOrigins]))

app.use('/api', apiRouter)
app.use(errorHandler)
