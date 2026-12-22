import { describe, expect, it } from 'vitest'
import { HisAgentPreprodAttestation } from './HisAgentPreprodAttestation.js'

const checks = Array.from({ length: 16 }, (_, index) => ({
  id: 'check-' + index, status: 'passed', evidenceDigest: 'a'.repeat(64),
}))
const valid = {
  ownerId: '507f1f77bcf86cd799439011',
  instanceId: 'proxui-1',
  runId: 'f7e6a10a-4f4e-4d7b-ae19-3b7c8fdb8a2c',
  environmentType: 'disposable',
  target: { serverId: '507f1f77bcf86cd799439012', guestType: 'lxc', guestId: 114, instanceId: 'proxui-1' },
  agentVersion: '2.66.0', protocolVersion: 1, proxmoxVersion: '8.3.2',
  checks, keyFingerprint: 'd'.repeat(64), bundleDigest: 'b'.repeat(64), runnerKeyId: 'ci-runner-1', runnerSignature: Buffer.alloc(64).toString('base64url'), attestationDigest: 'c'.repeat(64),
  submittedBy: '507f1f77bcf86cd799439013', status: 'submitted',
}

describe('HisAgentPreprodAttestation model', () => {
  it('accepts a disposable, target-bound evidence manifest', async () => {
    await expect(new HisAgentPreprodAttestation(valid).validate()).resolves.toBeUndefined()
  })

  it('rejects unsupported environment types, protocol versions and malformed digests', async () => {
    await expect(new HisAgentPreprodAttestation({ ...valid, environmentType: 'production' }).validate()).rejects.toThrow()
    await expect(new HisAgentPreprodAttestation({ ...valid, protocolVersion: 2 }).validate()).rejects.toThrow()
    await expect(new HisAgentPreprodAttestation({ ...valid, bundleDigest: 'bad' }).validate()).rejects.toThrow()
  })

  it('requires exactly sixteen immutable check results', async () => {
    await expect(new HisAgentPreprodAttestation({ ...valid, checks: checks.slice(1) }).validate()).rejects.toThrow()
  })

  it('uniquely identifies a pre-production run per owner and adapter instance', () => {
    const index = HisAgentPreprodAttestation.schema.indexes().find(([fields, options]) =>
      fields.ownerId === 1 && fields.instanceId === 1 && fields.runId === 1 && options.unique === true,
    )
    expect(index).toBeDefined()
  })
})
