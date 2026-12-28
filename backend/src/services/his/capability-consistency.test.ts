import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { hisStatusServiceIdSchema } from './client.js'
import { hisServices } from './catalog.js'

vi.mock('../../config/env.js', () => ({ env: {} }))

const read = (path: string) => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8')
const pythonSet = (source: string, name: string) => {
  const block = new RegExp(`${name} = frozenset\\(\\{([^}]*)\\}`).exec(source)?.[1] ?? ''
  return [...block.matchAll(/"([a-z0-9-]+)"/g)].map((match) => match[1]).sort()
}

describe('declared permissions and capabilities', () => {
  const protocol = read('installer/agent/protocol.py')

  it('agent and backend declare the same status services, and only status', () => {
    expect(pythonSet(protocol, 'REMOTE_SERVICES')).toEqual([...hisStatusServiceIdSchema.options].sort())
    expect(pythonSet(protocol, 'REMOTE_OPERATIONS')).toEqual(['status'])
  })

  it('the catalogue never declares an executable service', () => {
    expect(new Set(hisServices.map((service) => service.execution))).toEqual(new Set(['catalog-only']))
  })

  it('execution routes stay closed', () => {
    const routes = read('backend/src/routes/his.ts')
    expect(routes).toContain('executionReady: false')
    expect(routes).toMatch(/plans\/:planId\/resume'[\s\S]{0,120}status\(423\)/)
    expect(read('backend/src/services/his/orchestration.ts')).toMatch(/requestHisPlanExecution\([^)]*\): Promise<never>/)
  })

  it('the interface offers the same probes and the same administrator gates', () => {
    const view = read('frontend/src/views/HisView.vue')
    const declared = /const statusServiceIds = new Set\(\[([^\]]*)\]\)/.exec(view)?.[1] ?? ''
    expect([...declared.matchAll(/'([a-z0-9-]+)'/g)].map((match) => match[1]).sort()).toEqual([...hisStatusServiceIdSchema.options].sort())
    expect(view).toContain("auth.user?.role === 'admin' && statusReady.value")
    expect(read('frontend/src/views/AttentionView.vue')).toContain("const canDecide = computed(() => auth.user?.role === 'admin')")
  })

  it('every sensitive HIS route is admin-gated on the server', () => {
    for (const file of ['his', 'his-attention', 'his-maintenance']) {
      const source = read(`backend/src/routes/${file}.ts`)
      for (const [line, path] of source.matchAll(/Router\.(?:post|put|delete|patch)\('([^']+)'.*/g)) {
        if (path === '/simulate' || path === '/plans') continue // preview only, nothing is queued
        expect(line, `${file} ${path}`).toContain('requireAdmin')
      }
    }
  })
})
