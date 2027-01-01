import { createHash } from 'node:crypto'
import mongoose from 'mongoose'
import { ProxmoxMutation } from '../models/ProxmoxMutation.js'

type MigrationRecord = {
  id: string
  checksum: string
  description: string
  appliedAt: Date
}

type MigrationCollection = {
  createIndex(keys: Record<string, 1 | -1>, options: { unique?: boolean; name?: string }): Promise<unknown>
  findOne(filter: Record<string, unknown>): Promise<MigrationRecord | null>
  insertOne(document: MigrationRecord): Promise<unknown>
  indexes(): Promise<Array<{ name?: string; expireAfterSeconds?: number }>>
}

type MigrationDatabase = {
  collection(name: string): MigrationCollection
}

type IndexModel = {
  modelName: string
  createIndexes(): Promise<unknown>
}

type Migration = {
  id: string
  checksum: string
  description: string
  up(models: IndexModel[]): Promise<void>
}

const migrations: Migration[] = [
  {
    id: '2026-12-23-001-model-indexes',
    checksum: createHash('sha256').update('proxui:migration:2026-12-23-001-model-indexes:v1').digest('hex'),
    description: 'Create all declared Mongoose model indexes without dropping existing indexes.',
    async up(models) {
      for (const model of [...models].sort((a, b) => a.modelName.localeCompare(b.modelName))) {
        await model.createIndexes()
      }
    },
  },
  {
    id: '2026-12-24-001-proxmox-mutation-ledger-indexes',
    checksum: createHash('sha256').update('proxui:migration:2026-12-24-001-proxmox-mutation-ledger-indexes:v1').digest('hex'),
    description: 'Create the unique scoped idempotency index and lookup indexes for Proxmox mutation receipts.',
    async up() {
      await ProxmoxMutation.createIndexes()
    },
  },
  {
    id: '2026-12-24-002-proxmox-mutation-reconciliation-index',
    checksum: createHash('sha256').update('proxui:migration:2026-12-24-002-proxmox-mutation-reconciliation-index:v1').digest('hex'),
    description: 'Create the owner/server/state lookup index for unresolved Proxmox mutation receipts.',
    async up() {
      await ProxmoxMutation.createIndexes()
    },
  },
]

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
}

export async function runDatabaseMigrations(overrides: {
  database?: MigrationDatabase
  models?: IndexModel[]
  now?: () => Date
} = {}): Promise<void> {
  const database = overrides.database ?? mongoose.connection.db as unknown as MigrationDatabase | undefined
  if (!database) throw new Error('MongoDB must be connected before running schema migrations.')

  const models = overrides.models ?? Object.values(mongoose.models) as IndexModel[]
  const now = overrides.now ?? (() => new Date())
  const collection = database.collection('schema_migrations')
  await collection.createIndex({ id: 1 }, { unique: true, name: 'uniq_schema_migration_id' })

  for (const migration of migrations) {
    const existing = await collection.findOne({ id: migration.id })
    if (existing) {
      if (existing.checksum !== migration.checksum) {
        throw new Error(`Applied migration ${migration.id} has a different checksum; refusing to continue.`)
      }
      continue
    }

    await migration.up(models)
    try {
      await collection.insertOne({
        id: migration.id,
        checksum: migration.checksum,
        description: migration.description,
        appliedAt: now(),
      })
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error
      const concurrent = await collection.findOne({ id: migration.id })
      if (!concurrent || concurrent.checksum !== migration.checksum) {
        throw new Error(`Concurrent migration record for ${migration.id} is inconsistent.`)
      }
    }
  }

  // createIndexes() does not remove obsolete indexes. A legacy TTL index would
  // silently delete idempotency receipts and could make a delayed mutation new.
  const mutationIndexes = await database.collection('proxmoxmutations').indexes()
  const ttlIndex = mutationIndexes.find(index => typeof index.expireAfterSeconds === 'number')
  if (ttlIndex) {
    throw new Error('Proxmox mutation ledger contains a TTL index; refusing startup because receipts must not expire.')
  }
}
