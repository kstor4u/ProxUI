import mongoose from 'mongoose'
import { ProxmoxMutation } from '../dist/models/ProxmoxMutation.js'
import { executeProxmoxMutation } from '../dist/services/proxmox/idempotency.js'

const mongoUri = process.env.MONGODB_TEST_URI
const transportUrl = process.env.PROXMOX_TEST_TRANSPORT_URL
if (!mongoUri || !transportUrl) throw new Error('MongoDB and transport test URLs are required')

await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10_000 })
await ProxmoxMutation.createIndexes()

await executeProxmoxMutation({
  ownerId: '507f1f77bcf86cd799439011',
  serverId: '507f191e810c19729de860ea',
  route: 'POST /servers/:id/guests/:node/:type/:vmid/actions',
  operation: 'guest.start',
  target: { node: 'pve-test', guestType: 'qemu', guestId: 100 },
}, 'transport-crash-after-accept-0001', { action: 'start' }, async () => {
  const response = await fetch(transportUrl, { method: 'POST' })
  return { responseStatus: response.status }
})

// The parent test kills this process while fetch is still waiting for the
// upstream response. Reaching this line would mean the crash boundary failed.
process.exit(3)
