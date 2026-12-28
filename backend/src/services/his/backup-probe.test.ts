import { describe, expect, it } from 'vitest'
import { buildHisBackupVerificationReceipt, isHisBackupVerificationCurrent } from './backup-verification.js'
import { buildBackupProbeArchive, buildBackupProbeSignals, evaluateBackupProbe, findExactBackupListing, parsePbsVerificationUpid } from './backup-probe.js'

const now = new Date('2026-12-27T12:00:00.000Z')
const hex = (date: string) => Math.floor(Date.parse(date) / 1000).toString(16).toUpperCase().padStart(8, '0')
const upid = (date = '2026-12-26T12:00:00Z') => `UPID:pbs:000003E8:0000A1B2:00000001:${hex(date)}:verificationjob:store\\x3av1:root@pam:`
const volid = 'pbs:backup/ct/101/2026-12-20T01:00:00Z'
const listing = { volid, format: 'pbs-ct', size: 1024, ctime: Date.parse('2026-12-20T01:00:00Z') / 1000, vmid: 101, verification: { state: 'ok', upid: upid() } }
const scope = { serverId: 'server-1', node: 'pve', storage: 'pbs' }

describe('backup verification probe', () => {
  it('dates a PBS verification from its task identifier', () => {
    expect(parsePbsVerificationUpid(upid(), now)?.toISOString()).toBe('2026-12-26T12:00:00.000Z')
    expect(parsePbsVerificationUpid(upid('2027-01-01T00:00:00Z'), now)).toBeNull()
    expect(parsePbsVerificationUpid('UPID:pve:00001234:00005678:67000000:vzdump:101:root@pam:', now)).toBeNull()
  })

  it('records integrity only when Proxmox recorded a dated verification', () => {
    expect(evaluateBackupProbe(listing, now)).toMatchObject({ status: 'verified', observedAt: '2026-12-26T12:00:00.000Z' })
    expect(evaluateBackupProbe({ ...listing, verification: { state: 'failed', upid: upid() } }, now).status).toBe('failed')
  })

  it.each([
    ['no verification', { verification: undefined }],
    ['unexpected state', { verification: { state: 'running', upid: upid() } }],
    ['missing task date', { verification: { state: 'ok' } }],
    ['empty archive', { size: 0 }],
    ['missing creation date', { ctime: undefined }],
    ['verification older than the archive', { verification: { state: 'ok', upid: upid('2026-12-01T00:00:00Z') } }],
  ])('stays unknown: %s', (_label, change) => {
    expect(evaluateBackupProbe({ ...listing, ...change }, now).status).toBe('unknown')
  })

  it('refuses a proof that is too old to keep', () => {
    const old = { ...listing, ctime: Date.parse('2025-01-01T00:00:00Z') / 1000, verification: { state: 'ok', upid: upid('2025-01-02T00:00:00Z') } }
    expect(evaluateBackupProbe(old, now).status).toBe('unknown')
  })

  it('keeps an accepted old verification until after the reading date', () => {
    const result = evaluateBackupProbe({ ...listing, ctime: Date.parse('2026-06-01T00:00:00Z') / 1000, verification: { state: 'ok', upid: upid('2026-06-02T00:00:00Z') } }, now)
    const receipt = buildHisBackupVerificationReceipt({ ownerId: 'owner', archive: buildBackupProbeArchive(scope, listing), method: 'proxmox-verify', ...result }, now)
    expect(receipt.expiresAt.getTime()).toBeGreaterThan(now.getTime())
  })

  it('refuses absent or duplicated archives', () => {
    expect(findExactBackupListing([], volid)).toBe('absent')
    expect(findExactBackupListing({ data: [] }, volid)).toBe('absent')
    expect(findExactBackupListing([listing, listing], volid)).toBe('ambiguous')
    expect(findExactBackupListing([listing], volid)).toBe(listing)
  })

  it('does not reuse a proof once the archive is altered', () => {
    const receipt = buildHisBackupVerificationReceipt({
      ownerId: 'owner', archive: buildBackupProbeArchive(scope, listing), method: 'proxmox-verify', ...evaluateBackupProbe(listing, now),
    }, now)
    expect(receipt.evidenceLevel).toBe('integrity-verified')
    expect(isHisBackupVerificationCurrent(receipt, buildBackupProbeArchive(scope, { ...listing, size: 1023 }))).toBe(false)
  })

  it('raises on failure, clears on success and stays silent when unknown', () => {
    const archive = buildBackupProbeArchive(scope, listing)
    const signals = (change: object) => buildBackupProbeSignals(archive, evaluateBackupProbe({ ...listing, ...change }, now)).map((item) => item.kind)
    expect(signals({})).toEqual(['clear'])
    expect(signals({ verification: { state: 'failed', upid: upid() } })).toEqual(['raise'])
    expect(signals({ verification: undefined })).toEqual([])
  })
})
