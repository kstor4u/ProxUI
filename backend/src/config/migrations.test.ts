import { describe, expect, it, vi } from 'vitest'

vi.mock('../models/ProxmoxMutation.js', () => ({
  ProxmoxMutation: { createIndexes: vi.fn().mockResolvedValue([]) },
}))

import { ProxmoxMutation } from '../models/ProxmoxMutation.js'
import { runDatabaseMigrations } from './migrations.js'

function createDatabase() {
  const records = new Map<string, { id: string; checksum: string; description: string; appliedAt: Date }>()
  const mutationCollection = {
    indexes: vi.fn().mockResolvedValue([]),
  }
  const collection = {
    createIndex: vi.fn().mockResolvedValue('uniq_schema_migration_id'),
    findOne: vi.fn(async ({ id }: { id: string }) => records.get(id) ?? null),
    insertOne: vi.fn(async (record: { id: string; checksum: string; description: string; appliedAt: Date }) => {
      if (records.has(record.id)) throw { code: 11000 }
      records.set(record.id, record)
      return { acknowledged: true }
    }),
  }
  return {
    database: { collection: vi.fn((name: string) => name === 'proxmoxmutations' ? mutationCollection : collection) },
    collection, mutationCollection, records,
  }
}

describe('versioned database migrations', () => {
  it('creates model indexes in deterministic order and records the migration exactly once', async () => {
    const { database, collection, records } = createDatabase()
    const createA = vi.fn().mockResolvedValue([])
    const createB = vi.fn().mockResolvedValue([])
    const now = new Date('2026-12-23T00:00:00.000Z')

    await runDatabaseMigrations({
      database: database as never,
      models: [{ modelName: 'ZModel', createIndexes: createB }, { modelName: 'AModel', createIndexes: createA }],
      now: () => now,
    })

    expect(createA).toHaveBeenCalledOnce()
    expect(createB).toHaveBeenCalledOnce()
    expect(createA.mock.invocationCallOrder[0]).toBeLessThan(createB.mock.invocationCallOrder[0])
    expect(collection.createIndex).toHaveBeenCalledWith({ id: 1 }, { unique: true, name: 'uniq_schema_migration_id' })
    expect(records.size).toBe(3)
    expect(ProxmoxMutation.createIndexes).toHaveBeenCalledTimes(2)
    expect([...records.values()][0].appliedAt).toBe(now)

    await runDatabaseMigrations({
      database: database as never,
      models: [{ modelName: 'AModel', createIndexes: createA }, { modelName: 'ZModel', createIndexes: createB }],
      now: () => now,
    })
    expect(createA).toHaveBeenCalledOnce()
    expect(createB).toHaveBeenCalledOnce()
    expect(collection.insertOne).toHaveBeenCalledTimes(3)
    expect(ProxmoxMutation.createIndexes).toHaveBeenCalledTimes(2)
  })


  it('creates the Proxmox mutation ledger indexes through a dedicated upgrade migration', async () => {
    const { database, records } = createDatabase()
    const createIndexes = vi.mocked(ProxmoxMutation.createIndexes)
    createIndexes.mockClear()

    await runDatabaseMigrations({ database: database as never, models: [] })

    expect(createIndexes).toHaveBeenCalledTimes(2)
    expect([...records.values()].map(record => record.id)).toContain('2026-12-24-001-proxmox-mutation-ledger-indexes')
    expect([...records.values()].map(record => record.id)).toContain('2026-12-24-002-proxmox-mutation-reconciliation-index')
  })

  it('fails closed when an applied migration checksum changes', async () => {
    const { database, collection } = createDatabase()
    collection.findOne.mockResolvedValue({
      id: '2026-12-23-001-model-indexes', checksum: '0'.repeat(64),
      description: 'unexpected', appliedAt: new Date(),
    })
    const createIndexes = vi.fn().mockResolvedValue([])

    await expect(runDatabaseMigrations({
      database: database as never,
      models: [{ modelName: 'User', createIndexes }],
    })).rejects.toThrow(/different checksum/)
    expect(createIndexes).not.toHaveBeenCalled()
  })

  it('accepts a concurrent runner that has already recorded the same migration', async () => {
    const seed = createDatabase()
    await runDatabaseMigrations({ database: seed.database as never, models: [] })
    const record = [...seed.records.values()][0]
    const { database, collection } = createDatabase()
    collection.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(record)
    collection.insertOne.mockRejectedValueOnce({ code: 11000 })
    const createIndexes = vi.fn().mockResolvedValue([])

    await expect(runDatabaseMigrations({
      database: database as never,
      models: [{ modelName: 'User', createIndexes }],
    })).resolves.toBeUndefined()
    expect(createIndexes).toHaveBeenCalledOnce()
  })
  it('does not record a migration when any model index creation fails', async () => {
    const { database, collection, records } = createDatabase()
    const first = vi.fn().mockResolvedValue([])
    const failed = vi.fn().mockRejectedValue(new Error('index build failed'))
    const later = vi.fn().mockResolvedValue([])

    await expect(runDatabaseMigrations({
      database: database as never,
      models: [
        { modelName: 'AFirst', createIndexes: first },
        { modelName: 'BFailed', createIndexes: failed },
        { modelName: 'CLater', createIndexes: later },
      ],
    })).rejects.toThrow('index build failed')

    expect(first).toHaveBeenCalledOnce()
    expect(failed).toHaveBeenCalledOnce()
    expect(later).not.toHaveBeenCalled()
    expect(collection.insertOne).not.toHaveBeenCalled()
    expect(records.size).toBe(0)
  })

  it('does not build model indexes when the migration ledger index cannot be created', async () => {
    const { database, collection } = createDatabase()
    collection.createIndex.mockRejectedValue(new Error('migration ledger index unavailable'))
    const createIndexes = vi.fn().mockResolvedValue([])

    await expect(runDatabaseMigrations({
      database: database as never,
      models: [{ modelName: 'User', createIndexes }],
    })).rejects.toThrow('migration ledger index unavailable')

    expect(createIndexes).not.toHaveBeenCalled()
    expect(collection.findOne).not.toHaveBeenCalled()
    expect(collection.insertOne).not.toHaveBeenCalled()
  })

  it('refuses startup when a legacy TTL index could expire mutation receipts', async () => {
    const seed = createDatabase()
    await runDatabaseMigrations({ database: seed.database as never, models: [] })
    seed.mutationCollection.indexes.mockClear()
    seed.mutationCollection.indexes.mockResolvedValue([{ name: 'legacy_receipt_ttl', expireAfterSeconds: 0 }])

    await expect(runDatabaseMigrations({ database: seed.database as never, models: [] }))
      .rejects.toThrow(/mutation ledger contains a TTL index/)
    expect(seed.mutationCollection.indexes).toHaveBeenCalledOnce()
  })

  it('fails startup when MongoDB cannot verify mutation ledger indexes', async () => {
    const seed = createDatabase()
    seed.mutationCollection.indexes.mockRejectedValue(new Error('index metadata unavailable'))

    await expect(runDatabaseMigrations({ database: seed.database as never, models: [] }))
      .rejects.toThrow('index metadata unavailable')
  })

  it('fails startup when the migration completion record cannot be persisted', async () => {
    const { database, collection, records } = createDatabase()
    collection.insertOne.mockRejectedValue(new Error('migration ledger write unavailable'))
    const createIndexes = vi.fn().mockResolvedValue([])

    await expect(runDatabaseMigrations({
      database: database as never,
      models: [{ modelName: 'User', createIndexes }],
    })).rejects.toThrow('migration ledger write unavailable')

    expect(createIndexes).toHaveBeenCalledOnce()
    expect(records.size).toBe(0)
  })

})
