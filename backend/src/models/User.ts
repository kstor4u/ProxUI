import mongoose, { type Model } from 'mongoose'

interface UserRecord {
  email: string
  passwordHash: string
  role: 'admin' | 'user'
  sessionVersion: number
  isInitialAdmin: boolean
  deletionPendingAt: Date | null
}

const userSchema = new mongoose.Schema<UserRecord>({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['admin', 'user'], default: 'user', required: true },
  // Incremented whenever privileges change to invalidate every existing session.
  sessionVersion: { type: Number, default: 0, required: true, min: 0 },
  // Permanent marker for the one account allowed to win the initial bootstrap race.
  isInitialAdmin: { type: Boolean, default: false, select: false },
  // Blocks authentication while owner data erasure is being retried.
  deletionPendingAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false })

userSchema.set('toJSON', { transform: (_document, value) => {
  Reflect.deleteProperty(value, 'passwordHash')
  Reflect.deleteProperty(value, 'isInitialAdmin')
  return value
} })
userSchema.set('toObject', { transform: (_document, value) => {
  Reflect.deleteProperty(value, 'passwordHash')
  Reflect.deleteProperty(value, 'isInitialAdmin')
  return value
} })

userSchema.index(
  { isInitialAdmin: 1 },
  {
    unique: true,
    partialFilterExpression: { isInitialAdmin: true },
    name: 'one_initial_admin',
  },
)

export const User = (mongoose.models.User as Model<UserRecord> | undefined)
  ?? mongoose.model<UserRecord>('User', userSchema)
