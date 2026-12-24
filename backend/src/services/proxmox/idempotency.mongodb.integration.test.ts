import { vi } from 'vitest'

vi.mock('../audit/record.js', () => ({ recordCriticalAuditEvent: vi.fn().mockResolvedValue(undefined) }))

import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import mongoose from 'mongoose'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ProxmoxMutation } from '../../models/ProxmoxMutation.js'
import { User } from '../../models/User.js'
import { AuditLog } from '../../models/AuditLog.js'
import {
  completeProxmoxMutation,
  reserveProxmoxMutation,
  type ProxmoxMutationScope,
} from './idempotency.js'

const mongoUri = process.env.MONGODB_TEST_URI
const mongoDescribe = mongoUri ? describe : describe.skip

const scope: ProxmoxMutationScope = {
  ownerId: '507f1f77bcf86cd799439011',
  serverId: '507f191e810c19729de860ea',
  route: 'POST /servers/:id/guests/:node/:type/:vmid/actions',
  operation: 'guest.start',
  target: { node: 'pve-test', guestType: 'qemu', guestId: 100 },
}
const key = 'mongodb-replica-set-key-0001'

mongoDescribe('Proxmox mutation ledger against a MongoDB replica set', () => {
  beforeAll(async () => {
    if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for this suite')
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10_000 })
    await ProxmoxMutation.createIndexes()
    await User.updateOne({ _id: scope.ownerId }, { $setOnInsert: { email: 'mutation-audit-test@example.invalid', passwordHash: 'test-only-hash', role: 'admin', deletionPendingAt: null } }, { upsert: true })
    await ProxmoxMutation.deleteMany({})
    await AuditLog.deleteMany({ actorId: scope.ownerId })
  }, 30_000)

  beforeEach(async () => {
    await ProxmoxMutation.deleteMany({})
    await AuditLog.deleteMany({ actorId: scope.ownerId })
  })

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await ProxmoxMutation.deleteMany({})
      await AuditLog.deleteMany({ actorId: scope.ownerId })
      await User.deleteOne({ _id: scope.ownerId })
      await mongoose.disconnect()
    }
  })

  it('allows exactly one dispatch across concurrent identical upserts', async () => {
    const concurrent = await Promise.all(
      Array.from({ length: 24 }, () => reserveProxmoxMutation(scope, key, { action: 'start' })),
    )

    const dispatches = concurrent.filter((result) => result.kind === 'dispatch')
    const inProgress = concurrent.filter((result) => result.kind === 'in_progress')
    expect(dispatches).toHaveLength(1)
    expect(inProgress).toHaveLength(23)

    const winner = dispatches[0]
    if (!winner || winner.kind !== 'dispatch') throw new Error('Expected exactly one reservation winner')
    await completeProxmoxMutation(winner.receipt.operationId, {
      responseStatus: 202,
      taskId: 'UPID:pve-test:00001234:00000001:00000001:qmstart:100:root@pam:',
    })

    await expect(reserveProxmoxMutation(scope, key, { action: 'start' }))
      .resolves.toMatchObject({ kind: 'replay', receipt: { state: 'succeeded', responseStatus: 202 } })
    expect(await ProxmoxMutation.countDocuments({ ownerId: scope.ownerId, serverId: scope.serverId })).toBe(1)
  }, 30_000)


  it('does not redispatch a dispatching mutation after the worker process exits', async () => {
    const workerPath = fileURLToPath(new URL('../../../scripts/proxmox-idempotency-crash-worker.mjs', import.meta.url))
    execFileSync(process.execPath, [workerPath], {
      env: { ...process.env, MONGODB_TEST_URI: mongoUri },
      timeout: 20_000,
      stdio: 'pipe',
    })

    await expect(reserveProxmoxMutation(scope, 'process-crash-before-receipt-0001', { action: 'start' }))
      .resolves.toMatchObject({ kind: 'in_progress', receipt: { state: 'dispatching' } })
    expect(await ProxmoxMutation.countDocuments({
      ownerId: scope.ownerId,
      serverId: scope.serverId,
    })).toBe(1)
  }, 30_000)

  it('does not redispatch after the upstream accepts a request and the worker is killed before its response', async () => {
    let acceptedRequests = 0
    let markAccepted!: () => void
    const accepted = new Promise<void>((resolve) => { markAccepted = resolve })
    const upstream = createServer((_request, _response) => {
      acceptedRequests += 1
      markAccepted()
      // Simulate an upstream that has accepted the mutation but whose response
      // is lost. The child process is killed while this request remains open.
    })
    await new Promise<void>((resolve, reject) => {
      upstream.once('error', reject)
      upstream.listen(0, '127.0.0.1', resolve)
    })
    const address = upstream.address()
    if (!address || typeof address === 'string') throw new Error('Transport fixture did not bind')

    const workerPath = fileURLToPath(new URL('../../../scripts/proxmox-idempotency-transport-crash-worker.mjs', import.meta.url))
    const worker = spawn(process.execPath, [workerPath], {
      env: {
        ...process.env,
        MONGODB_TEST_URI: mongoUri,
        PROXMOX_TEST_TRANSPORT_URL: 'http://127.0.0.1:' + address.port + '/mutate',
      },
      stdio: 'ignore',
    })

    try {
      let timeout: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        accepted,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Upstream did not receive the mutation')), 15_000)
        }),
      ]).finally(() => { if (timeout) clearTimeout(timeout) })
      expect(acceptedRequests).toBe(1)
      const exited = new Promise<void>((resolve, reject) => {
        worker.once('exit', (code, signal) => signal === 'SIGKILL' ? resolve() : reject(new Error('Worker exited unexpectedly: ' + code + '/' + signal)))
        worker.once('error', reject)
      })
      worker.kill('SIGKILL')
      await exited
      await expect(reserveProxmoxMutation(scope, 'transport-crash-after-accept-0001', { action: 'start' }))
        .resolves.toMatchObject({ kind: 'in_progress', receipt: { state: 'dispatching' } })
      expect(acceptedRequests).toBe(1)
      expect(await ProxmoxMutation.countDocuments({ ownerId: scope.ownerId, serverId: scope.serverId })).toBe(1)
    } finally {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL')
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  }, 30_000)

  it('isolates identical keys by owner and server and conflicts on changed payloads', async () => {
    const original = await reserveProxmoxMutation(scope, key, { action: 'start' })
    expect(original.kind).toBe('dispatch')

    await expect(reserveProxmoxMutation(scope, key, { action: 'reboot' }))
      .resolves.toEqual({ kind: 'conflict' })

    const anotherOwner = await reserveProxmoxMutation({
      ...scope,
      ownerId: new mongoose.Types.ObjectId().toString(),
    }, key, { action: 'start' })
    const anotherServer = await reserveProxmoxMutation({
      ...scope,
      serverId: new mongoose.Types.ObjectId().toString(),
    }, key, { action: 'start' })

    expect(anotherOwner.kind).toBe('dispatch')
    expect(anotherServer.kind).toBe('dispatch')
  }, 30_000)
})
