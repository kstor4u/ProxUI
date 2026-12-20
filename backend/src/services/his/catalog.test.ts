import { describe, expect, it } from 'vitest'
import { hisServices } from './catalog.js'
import { hisServiceIdSchema } from './contracts.js'

describe('HIS service catalogue', () => {
  it('uses only service identifiers accepted by the job contract', () => {
    for (const service of hisServices) {
      expect(hisServiceIdSchema.safeParse(service.id).success).toBe(true)
    }
  })

  it('keeps the prompt defaults aligned with the HIS configuration', () => {
    const promptServices = hisServices
      .filter((service) => service.defaultMode === 'prompt')
      .map((service) => service.id)
      .sort()

    expect(promptServices).toEqual(['docker', 'files', 'swag', 'wireguard', 'xmrig'])
  })

  it('does not advertise a generic update operation', () => {
    for (const service of hisServices) {
      expect(service.operations).not.toContain('update')
    }
  })

  it('keeps ProxUI lifecycle capabilities limited to implemented actions', () => {
    const proxui = hisServices.find((service) => service.id === 'proxui')
    expect(proxui?.operations).toEqual(['status', 'reconfigure'])
  })
})
