import { Types } from 'mongoose'
import { describe, expect, it } from 'vitest'
import { HisBackupVerification } from '../../models/HisBackupVerification.js'
import { HisStatusObservation } from '../../models/HisStatusObservation.js'
import { ProxmoxTask } from '../../models/ProxmoxTask.js'
import { hisRuntimeRegistryEntrySchema } from './runtime.js'
import { buildStatusObservationSignals } from './attention-feed.js'
import { buildHisOperationsDossier, inspectHisOperationsDossier } from './operations-dossier.js'

/** Anonymised shapes written by earlier releases: they must stay readable without a migration. */
const ownerId = new Types.ObjectId()
const earliestObservation = {
  ownerId, jobId: '00000000-0000-0000-0000-000000000001', serviceId: 'swag', guestId: 101,
  state: 'running', components: [], observedAt: new Date('2026-01-01T00:00:00Z'),
}

describe('historical data compatibility', () => {
  it('loads a status observation written before route inventory existed', () => {
    expect(new HisStatusObservation(earliestObservation).validateSync()).toBeUndefined()
    expect(buildStatusObservationSignals(earliestObservation).map((item) => item.kind)).toEqual(['clear'])
  })

  it('loads a runtime entry without any observation', () => {
    expect(hisRuntimeRegistryEntrySchema.safeParse({
      schemaVersion: 1, serviceId: 'node', instanceId: 'node-old', relation: 'standalone',
      guest: { serverId: 'server', type: 'ct', id: 107 }, source: 'his-installer',
      discoveredAt: '2026-01-01T00:00:00Z', lastSeenAt: '2026-01-01T00:00:00Z', observations: {},
    }).success).toBe(true)
  })

  it('keeps a metadata-only receipt at its original level', () => {
    const receipt = new HisBackupVerification({
      ownerId, snapshotDigest: 'a'.repeat(64), evidenceDigest: 'b'.repeat(64),
      archive: { serverId: 's', node: 'n', storage: 'local', volid: 'local:backup/old.tar' },
      method: 'metadata-check', status: 'verified', evidenceLevel: 'metadata-valid',
      observedAt: new Date('2026-01-01T00:00:00Z'), expiresAt: new Date('2027-01-01T00:00:00Z'),
    })
    expect(receipt.validateSync()).toBeUndefined()
  })

  it('exports and re-reads rows missing optional task fields', () => {
    const task = new ProxmoxTask({ ownerId, serverId: new Types.ObjectId(), node: 'pve', taskId: 'UPID:old', guestType: 'lxc', vmid: 101, action: 'start', status: 'running' })
    const dossier = buildHisOperationsDossier({ proxuiVersion: '0.1.0', observations: [earliestObservation], tasks: [task.toObject()], events: [] })
    expect(inspectHisOperationsDossier(JSON.parse(JSON.stringify(dossier)))).toMatchObject({ valid: true })
  })
})
