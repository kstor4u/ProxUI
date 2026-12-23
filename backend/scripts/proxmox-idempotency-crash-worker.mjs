import mongoose from 'mongoose'
import { ProxmoxMutation } from '../dist/models/ProxmoxMutation.js'
import { reserveProxmoxMutation } from '../dist/services/proxmox/idempotency.js'

const mongoUri = process.env.MONGODB_TEST_URI
if (!mongoUri) throw new Error('MONGODB_TEST_URI is required')

await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10_000 })
await ProxmoxMutation.createIndexes()

const result = await reserveProxmoxMutation({
  ownerId: '507f1f77bcf86cd799439011',
  serverId: '507f191e810c19729de860ea',
  route: 'POST /servers/:id/guests/:node/:type/:vmid/actions',
  operation: 'guest.start',
  target: { node: 'pve-test', guestType: 'qemu', guestId: 100 },
}, 'process-crash-before-receipt-0001', { action: 'start' })

if (result.kind !== 'dispatch') {
  process.stderr.write('Expected the crash worker to claim the one dispatch slot.\n')
  process.exit(2)
}

// Deliberately terminate without a receipt or a second dispatch. This models
// process loss after the durable dispatching CAS and before local completion.
process.exit(0)
