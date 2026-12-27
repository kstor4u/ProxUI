import { describe, expect, it } from 'vitest'
import { buildHisOperationsDossier, inspectHisOperationsDossier, redactDossierText } from './operations-dossier.js'
import { buildSystemDiagnostic } from '../system-diagnostic.js'

const observedAt = new Date('2026-12-27T10:00:00.000Z')
const build = (summary = 'Serveur injoignable.') => buildHisOperationsDossier({
  proxuiVersion: '0.1.0',
  observations: [{ serviceId: 'swag', guestId: 101, state: 'running', observedAt, ownerId: 'owner-secret', jobId: 'job' }],
  tasks: [{ serverId: 'server-internal-id', action: 'backup-create', vmid: 101, status: 'stopped', exitStatus: 'OK', taskId: 'UPID:x', createdAt: observedAt }],
  events: [{ source: 'proxmox', code: 'server-unreachable', severity: 'high', state: 'active', summary, lastObservedAt: observedAt, ownerId: 'owner-secret' }],
  generatedAt: observedAt,
})

describe('operations dossier', () => {
  it('exports allowlisted fields only', () => {
    const text = JSON.stringify(build())
    for (const hidden of ['owner-secret', 'server-internal-id', 'UPID:x']) expect(text).not.toContain(hidden)
  })

  it.each([
    'password=hunter2',
    'PVEAPIToken=root@pam!x=abcd',
    'https://user:hunter2@host/path',
    '-----BEGIN PRIVATE KEY-----\nhunter2\n-----END PRIVATE KEY-----',
    'bot 123456789:hunter2hunter2hunter2hunter2',
  ])('redacts %s', (value) => {
    expect(redactDossierText(value)).not.toMatch(/hunter2|abcd/)
  })

  it('reports truncation as partial coverage', () => {
    const rows = Array.from({ length: 101 }, () => ({ serviceId: 'swag', guestId: 101, state: 'running', observedAt }))
    const dossier = buildHisOperationsDossier({ proxuiVersion: '1', observations: rows, tasks: [], events: [] })
    expect(dossier.observations).toHaveLength(100)
    expect(dossier.coverage.observations).toBe('partial')
  })

  it('accepts its own export as untrusted and refuses anything else', () => {
    expect(inspectHisOperationsDossier(JSON.parse(JSON.stringify(build())))).toMatchObject({ valid: true, trusted: false })
    for (const bad of [null, {}, { ...build(), schemaVersion: 2 }, { ...build(), command: 'rm' }]) {
      expect(inspectHisOperationsDossier(bad)).toEqual({ valid: false })
    }
  })

  it('diagnoses with states only and keeps unprobed workers unknown', () => {
    const diagnostic = buildSystemDiagnostic({
      databasePing: false, hisAgent: { configured: false, available: false }, hostNetworkAgentConfigured: true,
      telegramConfigured: false, production: true, proxmoxAllowlistConfigured: true, storage: null,
    })
    expect(diagnostic.status).toBe('unavailable')
    expect(diagnostic.checks).toMatchObject({ database: 'unavailable', hostNetworkAgent: 'unknown', storage: 'unknown' })
  })
})
