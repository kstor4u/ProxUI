import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getGuestBackups: vi.fn(), updateOne: vi.fn(), find: vi.fn(), feed: vi.fn() }))
const owner = '64b000000000000000000001'
const serverId = '64b000000000000000000002'

vi.mock('../config/env.js', () => ({ env: { PROXMOX_ALLOWED_CIDRS: [] } }))
vi.mock('../middleware/require-auth.js', () => ({ requireAuth: (req: any, _res: any, next: any) => { req.session = { userId: owner }; next() } }))
vi.mock('../middleware/require-admin.js', () => ({ requireAdmin: (_req: any, _res: any, next: any) => next() }))
vi.mock('../models/ServerConnection.js', () => ({ ServerConnection: { findOne: () => ({ select: async () => ({ _id: serverId }) }) } }))
vi.mock('../models/HisBackupVerification.js', () => ({ HisBackupVerification: { updateOne: mocks.updateOne, find: mocks.find } }))
vi.mock('../services/security/crypto.js', () => ({ decryptSecret: () => 'x' }))
vi.mock('../services/audit/record.js', () => ({ recordAuditEvent: vi.fn() }))
vi.mock('../services/his/attention-feed.js', () => ({ feedHisAttention: mocks.feed }))
vi.mock('../services/proxmox/client.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ProxmoxClient: class { getGuestBackups = mocks.getGuestBackups },
}))

const { proxmoxBackupsRouter } = await import('./proxmox-backups.js')
const { ProxmoxApiError } = await import('../services/proxmox/client.js')

let base = ''
let close: () => void
beforeAll(async () => {
  const app = express().use(express.json()).use(proxmoxBackupsRouter)
  const server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  close = () => server.close()
})
afterAll(() => close())
beforeEach(() => vi.clearAllMocks())

const volid = 'local:backup/vzdump-lxc-101-2026_12_20-01_00_00.tar.zst'
const probe = (body: object) => fetch(`${base}/servers/${serverId}/backup-evidence/probe`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const body = { node: 'pve', type: 'lxc', vmid: 101, storage: 'local', volid }

describe('backup evidence API', () => {
  it('records unknown, never verified, for a merely listed archive', async () => {
    mocks.getGuestBackups.mockResolvedValue([{ volid, size: 10, ctime: 1_700_000_000, vmid: 101 }])
    const response = await probe(body)
    expect(response.status).toBe(200)
    expect((await response.json() as any).verification).toMatchObject({ status: 'unknown', evidenceLevel: 'unknown' })
    expect(mocks.updateOne.mock.calls[0]?.[0]).toMatchObject({ ownerId: owner })
  })

  it.each([
    ['absent', [], 404],
    ['duplicated', [{ volid }, { volid }], 409],
  ])('writes no receipt for an %s archive', async (_label, listing, status) => {
    mocks.getGuestBackups.mockResolvedValue(listing)
    expect((await probe(body)).status).toBe(status)
    expect(mocks.updateOne).not.toHaveBeenCalled()
  })

  it('writes no receipt and leaks no detail when Proxmox or storage fails', async () => {
    mocks.getGuestBackups.mockRejectedValue(new Error('secret internal detail'))
    const response = await probe(body)
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(await response.text()).not.toContain('secret internal detail')
    mocks.getGuestBackups.mockRejectedValue(new ProxmoxApiError('Proxmox indisponible.'))
    expect((await probe(body)).status).toBeGreaterThanOrEqual(400)
    expect(mocks.updateOne).not.toHaveBeenCalled()
  })

  it('rejects an invalid scope before calling Proxmox', async () => {
    expect((await probe({ ...body, storage: '../etc' })).status).toBe(400)
    expect(mocks.getGuestBackups).not.toHaveBeenCalled()
  })

  it('exports a versioned owner-scoped dossier without internal fields', async () => {
    const record = {
      snapshotDigest: 'a'.repeat(64), archive: { serverId, node: 'pve', storage: 'local', volid },
      method: 'proxmox-verify', status: 'unknown', evidenceLevel: 'unknown', observedAt: new Date('2026-12-26T00:00:00Z'),
      evidenceDigest: 'b'.repeat(64), expiresAt: new Date('2027-01-25T00:00:00Z'), ownerId: owner, sourceTaskId: 'UPID:hidden', checks: ['free text'],
    }
    mocks.find.mockReturnValue({ select: () => ({ sort: () => ({ limit: () => ({ lean: async () => [record] }) }) }) })
    const query = new URLSearchParams({ node: 'pve', storage: 'local', volid })
    const json = await (await fetch(`${base}/servers/${serverId}/backup-evidence/export?${query}`)).text()
    const markdown = await (await fetch(`${base}/servers/${serverId}/backup-evidence/export?${query}&format=markdown`)).text()
    expect(JSON.parse(json)).toMatchObject({ schemaVersion: 1, recordCount: 1 })
    for (const text of [json, markdown]) for (const hidden of [owner, 'UPID:hidden', 'free text']) expect(text).not.toContain(hidden)
    expect(mocks.find.mock.calls[0]?.[0]).toMatchObject({ ownerId: owner })
  })
})
